'use strict';

async function replaceQuery(page, input, query) {
  const lease = require('./interactionLease');
  lease.assert(page);
  const ready = await input.evaluate(el => {
    if (!el.isConnected || el.disabled || el.readOnly || !el.getClientRects().length ||
        el.closest('[aria-hidden="true"],[inert]') || el.selectionStart === null) return false;
    el.focus();
    el.select();
    return el.ownerDocument.activeElement === el &&
      el.selectionStart === 0 && el.selectionEnd === el.value.length;
  });
  if (!ready) throw Error('robe_location_input_not_ready');
  lease.assert(page);
  // Keep the old value selected until the first key replaces it. Clearing
  // first lets a controlled combobox restore the previous city. Use the same
  // per-character delay range as the title, checking focus and lease each time.
  for (const character of String(query)) {
    lease.assert(page);
    if (!await input.evaluate(el => el.isConnected && el.ownerDocument.activeElement === el)) {
      throw Error('robe_location_input_focus_lost');
    }
    if (require('./interactionBudget').timeout(page, 60000) <= 0) throw Error('robe_location_typing_deadline');
    await input.type(character, {delay: 45 + Math.floor(Math.random() * 96)});
  }
  await assertQuery(input, query);
}

async function assertQuery(input, query) {
  if (await input.evaluate(el => el.isConnected && el.value) !== query) {
    throw Error('robe_location_input_value_mismatch');
  }
}

// Runs in the page. Bind the suggestion to the location input when the
// combobox provides an owned list. A different field's option is not proof.
function suggestionNode(input, query, city) {
  const visible = element => {
    const bounds = element?.getBoundingClientRect();
    return bounds?.width > 2 && bounds.height > 2 && getComputedStyle(element).visibility === 'visible' &&
      !element.closest('[hidden],[aria-hidden="true"],[inert]');
  };
  if (!visible(input) || input.value !== query || input.getAttribute('aria-expanded') === 'false') return false;
  const ids = [input.getAttribute('aria-controls'), input.getAttribute('aria-owns')].filter(Boolean).join(' ').split(/\s+/).filter(Boolean);
  const owned = ids.map(id => document.getElementById(id)).filter(visible);
  if (ids.length && !owned.length) return false;
  const lists = [...document.querySelectorAll('[role="listbox"]')].filter(visible);
  if (!ids.length && lists.length > 1) return false;
  const roots = owned.length ? owned : lists.length ? lists : [document];
  const normalize = value => String(value || '').normalize('NFD').replace(/\p{M}/gu,'').toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu,' ').trim();
  const full = normalize(query);
  const firstPart = value => String(value || '').split(/[,\n]|\s[-–—]\s/)[0];
  const states = '(?:ac|al|ap|am|ba|ce|df|es|go|ma|mt|ms|mg|pa|pb|pr|pe|pi|rj|rn|rs|ro|rr|sc|sp|se|to)';
  const explicitState = value => normalize(value).match(new RegExp(`\\s(${states})(?: brasil| brazil)?$`))?.[1];
  const name = normalize(firstPart(query)).replace(new RegExp(`\\s${states}$`),'');
  const state = explicitState(query);
  const cityName = normalize(city);
  if (!name) return false;
  const options = [...new Set(roots.flatMap(root => [...root.querySelectorAll('[role="option"]')]))];
  const choices = [];
  for (const element of options) {
    if (!visible(element) || element.closest('[aria-disabled="true"],[aria-busy="true"]')) continue;
    const raw = element.getAttribute('aria-label') || element.innerText || element.textContent;
    const label = normalize(raw);
    const optionState = explicitState(raw);
    if (state && optionState && state !== optionState) continue;
    const samePlace = normalize(firstPart(raw)) === name || label === full;
    const withCity = cityName && ` ${label} `.startsWith(` ${name} ${cityName} `);
    if (!samePlace && !withCity) continue;
    choices.push({ element, label, score: label === full ? 3 : cityName && ` ${label} `.includes(` ${cityName} `) ? 2 : 1 });
  }
  // A React row can expose role=option on both the wrapper and its child.
  // Collapse matching ancestor/descendant labels only. Independent rows
  // with the same name are still ambiguous and must never be auto-picked.
  const rows = choices.filter(parent => !choices.some(child => child !== parent && child.label === parent.label &&
    parent.element.contains(child.element)));
  rows.sort((a,b) => b.score - a.score);
  if (rows.length && rows[0].score > (rows[1]?.score || 0)) return rows[0].element;
  if (!choices.length && roots.some(root => root !== document && !root.closest('[aria-busy="true"]') &&
    [...root.querySelectorAll('[role="status"],[role="alert"],[role="option"]')].some(el => visible(el) &&
      /^(?:nenhum resultado|nenhuma localizacao|no results|no locations)(?:\s|$)/.test(normalize(el.innerText))))) return 'autocomplete_empty';
  return false;
}

function keyboardSelection(input, option, query, waitForHighlight = false) {
  if (!input.isConnected || !option.isConnected || input.ownerDocument.activeElement !== input ||
      input.value !== query || input.getAttribute('aria-expanded') !== 'true') return 'unavailable';
  const controls = [input.getAttribute('aria-controls'), input.getAttribute('aria-owns')]
    .filter(Boolean).join(' ').split(/\s+/);
  if (!controls.some(id => id && input.ownerDocument.getElementById(id)?.contains(option))) return 'unavailable';
  const activeId = input.getAttribute('aria-activedescendant');
  const active = activeId ? input.ownerDocument.getElementById(activeId) : null;
  if (!active) return waitForHighlight ? false : 'unselected';
  if (active.getAttribute('role') !== 'option' || active.closest('[aria-hidden="true"],[aria-disabled="true"],[inert]')) return 'other';
  const label = element => (element.getAttribute('aria-label') || element.innerText || element.textContent || '').replace(/\s+/g, ' ').trim();
  const sameRow = active === option || (active.contains(option) || option.contains(active)) && label(active) === label(option);
  return sameRow ? 'selected' : 'other';
}

async function selectSuggestion(page, input, query, city) {
  const lease = require('./interactionLease');
  const budget = require('./interactionBudget');
  const timeout = budget.timeout(page, 60000);
  if (timeout <= 0) throw Error('interaction_deadline_elapsed');
  lease.assert(page);
  let suggestion;
  try {
    suggestion = await page.waitForFunction(suggestionNode, { timeout, polling: 800 }, input, query, city);
    lease.assert(page);
    if (budget.timeout(page, 1) <= 0) throw Error('interaction_deadline_elapsed');
    const option = suggestion.asElement();
    if (!option) return { ok: false, reason: 'autocomplete_empty' };
    await assertQuery(input, query);
    const label = await option.evaluate(element => element.getAttribute('aria-label') || element.innerText || element.textContent);
    lease.assert(page);
    let highlight = await page.evaluate(keyboardSelection, input, option, query);
    if (highlight !== 'unavailable') {
      await page.keyboard.press('ArrowDown');
      const highlightTimeout = budget.timeout(page, 1200);
      if (highlightTimeout <= 0) throw Error('interaction_deadline_elapsed');
      let waiting;
      try {
        waiting = await page.waitForFunction(keyboardSelection, { timeout: highlightTimeout, polling: 100 }, input, option, query, true);
        highlight = await waiting.jsonValue();
      } catch (error) {
        if (error?.name !== 'TimeoutError') throw error;
      } finally { await waiting?.dispose().catch(() => {}); }
    }
    lease.assert(page);
    if (highlight === 'selected' && await page.evaluate(keyboardSelection, input, option, query) === 'selected') {
      lease.assert(page);
      await page.keyboard.press('Enter');
      return { ok: true, label, method: 'keyboard' };
    }
    await assertQuery(input, query);
    lease.assert(page);
    await option.click();
    return { ok: true, label, method: 'click' };
  } catch (error) {
    lease.assert(page);
    if (budget.timeout(page, 1) <= 0) throw Error('interaction_deadline_elapsed');
    if (error?.name === 'TimeoutError') return { ok: false, reason: 'autocomplete_no_matching_option' };
    // React can replace a menu row while it is being selected.
    if (/detached|not clickable|node is not/i.test(String(error?.message || '')) && !page.isClosed?.()) {
      return { ok: false, reason: 'autocomplete_option_changed' };
    }
    throw error;
  } finally { await suggestion?.dispose().catch(() => {}); }
}

function probe(expected = []) {
  const visible = el => {
    if (!el || el.closest('[aria-hidden="true"],[inert]')) return false;
    const rect = el.getBoundingClientRect(), style = getComputedStyle(el);
    return rect.width > 2 && rect.height > 2 && style.display !== 'none' && style.visibility !== 'hidden';
  };
  const input = [...document.querySelectorAll('input[aria-label="Localização"],input[aria-label="Location"]')].find(visible);
  const next = [...document.querySelectorAll('[role="button"],button')].find(el =>
    visible(el) && /^(Avançar|Next|Publicar|Publish)$/.test((el.getAttribute('aria-label') || el.textContent || '').trim()) &&
    el.getAttribute('aria-disabled') !== 'true' && !el.disabled
  );
  const busy = [...document.querySelectorAll('[role="progressbar"],[aria-busy="true"]')].some(visible);
  const invalid = input?.getAttribute('aria-invalid') === 'true';
  const normalize = value => String(value || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const ownedMenuOpen = expected.length > 0 && input?.getAttribute('aria-expanded') === 'true' &&
    [input.getAttribute('aria-controls'), input.getAttribute('aria-owns')].filter(Boolean).join(' ').split(/\s+/)
      .some(id => id && visible(document.getElementById(id)));
  const matches = !expected.length || !ownedMenuOpen && expected.some(value => normalize(value) === normalize(input?.value));
  return {valid: !!input?.value.trim() && matches && !invalid && !!next && !busy, invalid: !!invalid && !busy};
}

async function waitSelection(page, {timeoutMs = 60000, expected = [], clock = Date.now, pause = ms => new Promise(r => setTimeout(r, ms))} = {}) {
  const until = clock() + require('./interactionBudget').timeout(page, timeoutMs);
  let validSince = null, invalidSince = null;
  while (clock() < until) {
    if (page.browser?.()?.__ctRobeRail?.operationSnapshot?.()?.healthy === false) throw Error('robe_location_proxy_unhealthy');
    require('./interactionLease').assert(page);
    const state = await page.evaluate(probe, expected);
    validSince = state.valid ? validSince ?? clock() : null;
    invalidSince = state.invalid ? invalidSince ?? clock() : null;
    if (validSince !== null && clock() - validSince >= 500) return {ok: true};
    if (invalidSince !== null && clock() - invalidSince >= 3000) return {ok: false, rejected: true};
    await pause(500);
  }
  return {ok: false, rejected: false, error: 'robe_location_validation_not_ready'};
}

module.exports = {replaceQuery, assertQuery, probe, selectSuggestion, waitSelection};
