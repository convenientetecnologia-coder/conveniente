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

function probe() {
  const visible = el => {
    if (!el || el.closest('[aria-hidden="true"],[inert]')) return false;
    const rect = el.getBoundingClientRect(), style = getComputedStyle(el);
    return rect.width > 2 && rect.height > 2 && style.display !== 'none' && style.visibility !== 'hidden';
  };
  const input = [...document.querySelectorAll('input[aria-label="Localização"]')].find(visible);
  const next = [...document.querySelectorAll('[role="button"],button')].find(el =>
    visible(el) && /^(Avançar|Next|Publicar|Publish)$/.test((el.getAttribute('aria-label') || el.textContent || '').trim()) &&
    el.getAttribute('aria-disabled') !== 'true' && !el.disabled
  );
  const busy = [...document.querySelectorAll('[role="progressbar"],[aria-busy="true"]')].some(visible);
  const invalid = input?.getAttribute('aria-invalid') === 'true';
  return {valid: !!input?.value.trim() && !invalid && !!next && !busy, invalid: !!invalid && !busy};
}

async function waitSelection(page, {timeoutMs = 60000, clock = Date.now, pause = ms => new Promise(r => setTimeout(r, ms))} = {}) {
  const until = clock() + require('./interactionBudget').timeout(page, timeoutMs);
  let validSince = null, invalidSince = null;
  while (clock() < until) {
    if (page.browser?.()?.__ctRobeRail?.operationSnapshot?.()?.healthy === false) throw Error('robe_location_proxy_unhealthy');
    const state = await page.evaluate(probe);
    validSince = state.valid ? validSince ?? clock() : null;
    invalidSince = state.invalid ? invalidSince ?? clock() : null;
    if (validSince !== null && clock() - validSince >= 500) return {ok: true};
    if (invalidSince !== null && clock() - invalidSince >= 3000) return {ok: false, rejected: true};
    await pause(500);
  }
  return {ok: false, rejected: false, error: 'robe_location_validation_not_ready'};
}

module.exports = {replaceQuery, assertQuery, probe, waitSelection};
