'use strict';

const lease = require('./interactionLease');
const budget = require('./interactionBudget');
const readiness = require('./interactionReadiness');
const cadence = require('./uiCadence');

// Runs in the existing work page. No navigation, browser/profile changes,
// publication, or chair acquisition is performed by this helper.
function inspect(field, mode = 'state') {
  const norm = value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/\s+/g, ' ').trim();
  const wanted = norm(field);
  const description = wanted === 'descricao' || wanted === 'description';
  const aliases = description ? ['descricao', 'description'] : ['localizacao', 'location'];
  const painted = element => {
    if (!element?.isConnected || element.closest('[hidden],[aria-hidden="true"],[inert]')) return false;
    const rect = element.getBoundingClientRect(), style = getComputedStyle(element);
    return rect.width > 3 && rect.height > 3 && style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) !== 0;
  };
  const names = element => [element.getAttribute('aria-label'), element.getAttribute('placeholder'),
    ...(element.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean).map(id => document.getElementById(id)?.innerText),
    ...Array.from(element.labels || [], label => label.innerText),
    element.closest('label')?.innerText
  ].map(norm).filter(Boolean);
  const named = (element, labels) => names(element).some(name => labels.some(label => name === label || name.startsWith(label + ' ') || name.startsWith(label + ':')));
  const dialogs = [...document.querySelectorAll('[aria-modal="true"],[role="dialog"],dialog[open]')].filter(painted);
  let root = dialogs.at(-1) || document.body;
  if (!dialogs.length) {
    const titles = [...root.querySelectorAll('input,textarea')].filter(element => painted(element) && named(element, ['titulo', 'title']));
    if (titles.length === 1) root = titles[0].closest('form,aside,[role="complementary"],[role="main"],main') || root;
  }
  if (!root) return mode === 'state' ? { ready: false, reason: 'document_missing', busy: true } : null;
  const selector = description ? 'textarea,[role="textbox"][contenteditable="true"]' : 'input:not([type="hidden"]),[contenteditable="true"][role="combobox"]';
  const fields = [...root.querySelectorAll(selector)].filter(element => {
    if (!painted(element)) return false;
    if (named(element, aliases)) return true;
    // Labels can be siblings in a single-field container rather than <label>.
    for (let parent = element.parentElement, level = 0; parent && root.contains(parent) && level < 3; parent = parent.parentElement, level++) {
      if (parent.querySelectorAll(selector).length !== 1) break;
      if ([...parent.querySelectorAll('span,label')].some(label => aliases.includes(norm(label.innerText)))) return true;
    }
    return false;
  });
  const usable = fields.filter(element => !element.disabled && !element.readOnly && !element.closest('[aria-disabled="true"],[aria-busy="true"]'));
  const controls = [...root.querySelectorAll('button,[role="button"],input[type="button"],input[type="submit"],summary')].filter(painted);
  const label = element => norm(element.getAttribute('aria-label') || element.innerText || element.value);
  const expandLabels = ['mais detalhes', 'ver mais', 'adicionar detalhes', 'more details', 'see more', 'show more'];
  const openLabels = ['menos detalhes', 'ocultar detalhes', 'fewer details', 'hide details', 'see less'];
  const expanders = controls.filter(element => expandLabels.includes(label(element)) || openLabels.includes(label(element)))
    .filter(element => !controls.some(other => other !== element && element.contains(other) &&
      (expandLabels.includes(label(other)) || openLabels.includes(label(other)))));
  const expander = expanders.length === 1 ? expanders[0] : null;
  const expanded = expander?.getAttribute('aria-expanded') === 'true' || (expander && openLabels.includes(label(expander))) ? 'open'
    : expander?.getAttribute('aria-expanded') === 'false' ? 'closed' : expander ? 'unknown' : 'absent';
  const nexts = controls.filter(element => ['avancar', 'next'].includes(label(element)) && !element.disabled &&
    element.getAttribute('aria-disabled') !== 'true' && !element.closest('[aria-busy="true"],[aria-disabled="true"]'));
  const busy = document.readyState === 'loading' || !!root.closest('[aria-busy="true"]') ||
    [...root.querySelectorAll('[aria-busy="true"],[role="progressbar"]')].some(painted);
  if (mode === 'field') return usable.length === 1 ? usable[0] : null;
  if (mode === 'expander') return !fields.length && !busy && expander && expanded !== 'open' && !expander.disabled &&
    expander.getAttribute('aria-disabled') !== 'true' ? expander : null;
  if (mode === 'next') return !fields.length && !busy && nexts.length === 1 ? nexts[0] : null;
  return { ready: usable.length === 1, reason: fields.length > 1 ? 'field_ambiguous' : fields.length ? 'field_disabled' : 'field_missing',
    fieldCount: fields.length, expanded, expanderCount: expanders.length, nextCount: nexts.length, busy,
    signature: location.href + '|' + [...root.querySelectorAll('input,textarea,[role="combobox"],h1,h2,h3')]
      .filter(painted).map(element => names(element).join(':') || norm(element.innerText)).sort().join('|') };
}

async function ensureField(page, field, { timeoutMs = 60000, allowNext = false, maxNextSteps = 2,
  prepareCategory = null, onEvent = () => {}, clock = Date.now, pause = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  if (!['Descrição', 'Localização'].includes(field)) throw Error('robe_optional_field_invalid');
  if (allowNext && field !== 'Localização') throw Error('robe_description_cannot_advance');
  const started = clock(), allowed = budget.timeout(page, timeoutMs, started);
  let until = started + allowed, categoryPrepared = false;
  let expandClicks = 0, nextClicks = 0, signature = null, stableSince = started, clickedAt = 0, last;
  const advanced = new Set();
  const emit = (step, extra = {}) => { try { onEvent({ step, field, elapsedMs: clock() - started, budgetMs: allowed, ...extra }); } catch {} };
  const remaining = () => budget.timeout(page, Math.max(0, until - clock()), clock());
  async function click(mode) {
    lease.assert(page);
    const handle = await page.evaluateHandle(inspect, field, mode), element = handle.asElement();
    try {
      if (!element) return false;
      const stable = await readiness.waitElement(page, element, { timeoutMs: Math.min(15000, remaining()), stableMs: 200, pollMs: 80 });
      if (!stable.ok) return false;
      await cadence.wait(page, 1200+Math.floor(Math.random()*1201), { clock, sleep: pause, deadlineAt: until });
      lease.assert(page);
      const current = await page.evaluate(inspect, field);
      if (current.fieldCount || current.busy || mode === 'expander' && current.expanded === 'open') return false;
      if (mode === 'next' && (current.signature !== signature || advanced.has(current.signature))) return false;
      await element.click(); return true;
    } finally { await handle.dispose(); }
  }
  while (clock() < until && remaining() > 0) {
    if (page.isClosed?.()) throw Error('robe_optional_field_page_closed');
    lease.assert(page);
    last = await page.evaluate(inspect, field);
    if (last.signature !== signature || last.busy) { signature = last.signature; stableSince = clock(); }
    if (last.ready) {
      const handle = await page.evaluateHandle(inspect, field, 'field'), element = handle.asElement();
      try {
        if (element) {
          const proof = await readiness.waitElement(page, element, { timeoutMs: Math.min(15000, remaining()), stableMs: 120, pollMs: 60 });
          if (proof.ok) {
            const result = { ok: true, field, elapsedMs: clock() - started, expandClicks, nextClicks };
            emit('optional_field_ready', result); return result;
          }
        }
      } finally { await handle.dispose(); }
    } else if (field === 'Descrição' && !last.fieldCount && !last.busy && last.expanderCount === 0 &&
      !categoryPrepared && typeof prepareCategory === 'function') {
      categoryPrepared = true;
      const dependencyStarted = clock(), applied = await prepareCategory();
      if (applied !== false) {
        // Category has its own bounded readiness wait. Preserve the field's
        // remaining allowance afterwards without extending the real lease.
        const dependencyMs = clock() - dependencyStarted;
        until += dependencyMs;
        emit('optional_field_dependency', { dependency: 'category', dependencyMs });
      }
      continue;
    } else if (!last.fieldCount && !last.busy && last.expanderCount === 1 && last.expanded !== 'open' && expandClicks === 0) {
      if (await click('expander')) { expandClicks++; clickedAt = clock(); stableSince = clock(); emit('optional_field_expand', { expandClicks, nextClicks }); }
    } else if (allowNext && !last.fieldCount && !last.busy && last.nextCount === 1 && last.expanderCount <= 1 &&
      (last.expanded === 'absent' || last.expanded === 'open' || last.expanded === 'unknown' && expandClicks > 0 && clock() - clickedAt >= 5000) &&
      clock() - stableSince >= 1500 && nextClicks < maxNextSteps && !advanced.has(signature)) {
      if (await click('next')) {
        advanced.add(signature); nextClicks++; expandClicks = 0; clickedAt = 0; stableSince = clock();
        emit('optional_field_next_step', { nextClicks });
      }
    }
    await pause(Math.min(1000, remaining()));
  }
  const error = Error('robe_optional_field_unavailable:' + field);
  error.fieldEvidence = { field, reason: last?.reason || 'budget_exhausted', expanded: last?.expanded || 'unknown',
    busy: last?.busy ?? null, elapsedMs: clock() - started, budgetMs: allowed, expandClicks, nextClicks };
  emit('optional_field_timeout', error.fieldEvidence); throw error;
}
async function findField(page, field, options) {
  await ensureField(page, field, options);
  lease.assert(page);
  const handle = await page.evaluateHandle(inspect, field, 'field'), element = handle.asElement();
  if (!element) { await handle.dispose(); throw Error('robe_optional_field_changed:' + field); }
  return element;
}
module.exports = { inspect, ensureField, findField };
