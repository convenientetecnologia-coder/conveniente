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

// A consulta do catálogo aciona a busca. O formulário escolhe o rótulo final.
function locationMenu(input, query, afterDown = false) {
  const visible = element => {
    const bounds = element?.getBoundingClientRect();
    return bounds?.width > 2 && bounds.height > 2 && getComputedStyle(element).visibility === 'visible' &&
      !element.closest('[hidden],[aria-hidden="true"],[inert]');
  };
  if (!visible(input) || input.disabled || input.readOnly || input.getAttribute('aria-expanded') === 'false') return false;
  if (!afterDown && (input.value !== query || document.activeElement !== input)) return false;
  const ids = [input.getAttribute('aria-controls'), input.getAttribute('aria-owns')]
    .filter(Boolean).join(' ').split(/\s+/).filter(Boolean);
  const roots = ids.length ? ids.map(id => document.getElementById(id)).filter(visible)
    : [...document.querySelectorAll('[role="listbox"]')].filter(visible);
  if (!roots.length || !ids.length && roots.length !== 1) return false;

  const available = element => visible(element) && !element.closest('[aria-disabled="true"],[aria-busy="true"]');
  const options = roots.flatMap(root => [...root.querySelectorAll('[role="option"]')]).filter(available);
  const emptyNotice = roots.some(root => [...root.querySelectorAll('[role="status"],[role="alert"],[role="option"]')]
    .some(element => available(element) && /^(?:nenhum resultado|nenhuma localização|no results|no locations)\b/i.test(element.innerText.trim())));
  if (emptyNotice) return afterDown ? false : 'autocomplete_empty';
  if (!options.length) return false;

  if (afterDown) {
    const inMenu = element => !!element && roots.some(root => root.contains(element));
    if (document.activeElement !== input && !inMenu(document.activeElement)) return false;
    const activeId = input.getAttribute('aria-activedescendant');
    if (activeId) {
      const active = document.getElementById(activeId);
      if (!inMenu(active) || !options.some(option => option === active || option.contains(active) || active.contains(option))) return false;
    }
  }
  return 'ready';
}

async function selectSuggestion(page, input, query) {
  const lease = require('./interactionLease');
  const timeout = require('./interactionBudget').timeout(page, 60000);
  if (timeout <= 0) throw Error('interaction_deadline_elapsed');
  lease.assert(page);
  let menu;
  try {
    menu = await page.waitForFunction(locationMenu, { timeout, polling: 800 }, input, query);
    if (await menu.jsonValue() === 'autocomplete_empty') return { ok: false, reason: 'autocomplete_empty' };
    if (await page.evaluate(locationMenu, input, query) !== 'ready') return { ok: false, reason: 'autocomplete_option_changed' };
    lease.assert(page);
    await page.keyboard.press('ArrowDown');
    if (await page.evaluate(locationMenu, input, query, true) !== 'ready') return { ok: false, reason: 'autocomplete_option_changed' };
    lease.assert(page);
    await page.keyboard.press('Enter');
    return { ok: true, method: 'keyboard' };
  } catch (error) {
    lease.assert(page);
    if (error?.name === 'TimeoutError') return { ok: false, reason: 'autocomplete_no_matching_option' };
    if (/detached|not clickable|node is not/i.test(String(error?.message || '')) && !page.isClosed?.()) {
      return { ok: false, reason: 'autocomplete_option_changed' };
    }
    throw error;
  } finally { await menu?.dispose().catch(() => {}); }
}

function probe() {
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
  const menuOpen = input?.getAttribute('aria-expanded') === 'true';
  const value = input?.value.trim() || '';
  return { valid: !!value && !menuOpen && !invalid && !!next && !busy, invalid: !!invalid && !busy, value };
}

async function waitSelection(page, {timeoutMs = 60000, clock = Date.now, pause = ms => new Promise(r => setTimeout(r, ms))} = {}) {
  const until = clock() + require('./interactionBudget').timeout(page, timeoutMs);
  let validSince = null, invalidSince = null;
  while (clock() < until) {
    if (page.browser?.()?.__ctRobeRail?.operationSnapshot?.()?.healthy === false) throw Error('robe_location_proxy_unhealthy');
    require('./interactionLease').assert(page);
    const state = await page.evaluate(probe);
    validSince = state.valid ? validSince ?? clock() : null;
    invalidSince = state.invalid ? invalidSince ?? clock() : null;
    if (validSince !== null && clock() - validSince >= 500) return { ok: true, ...(typeof state.value === 'string' ? { value: state.value } : {}) };
    if (invalidSince !== null && clock() - invalidSince >= 3000) return { ok: false, rejected: true };
    await pause(500);
  }
  return { ok: false, rejected: false, error: 'robe_location_validation_not_ready' };
}

module.exports = {replaceQuery, assertQuery, probe, selectSuggestion, waitSelection};
