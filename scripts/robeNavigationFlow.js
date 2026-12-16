'use strict';

// Navigation on an already leased work tab. This module never opens a browser,
// restores cookies, publishes, acquires a chair or changes request interception.
const lease = require('./interactionLease');
const budget = require('./interactionBudget');
const readiness = require('./interactionReadiness');

const FLOW_WEIGHTS = Object.freeze([25, 25, 20, 15, 5, 5, 5]);
const FIELDS = Object.freeze(['photos', 'title', 'price', 'category', 'condition', 'description']);
const SEARCH_ITEMS = Object.freeze(['sofa', 'geladeira', 'bicicleta', 'mesa', 'celular', 'tv', 'fogao', 'guarda roupa', 'cadeira', 'microondas']);
const CREATE_PATH = '/marketplace/create/item';
const ROUTE_CONTROL_TIMEOUT_MS = 18000;

function createNavigationFlow({ random = Math.random, sleep = ms => new Promise(r => setTimeout(r, ms)), clock = Date.now, baseUrl = 'https://www.facebook.com' } = {}) {
  const origin = new URL(baseUrl).origin;
  const integer = (min, max) => {
    if (!Number.isFinite(min) || !Number.isFinite(max) || min < 0 || max < min) throw new RangeError('invalid_navigation_interval');
    const unit = Math.max(0, Math.min(1 - Number.EPSILON, Number(random()) || 0));
    return Math.ceil(min) + Math.floor(unit * (Math.floor(max) - Math.ceil(min) + 1));
  };
  const emit = (options, event, detail = {}) => {
    try { options.onEvent?.({ step: event, level: event === 'navigation_warning' ? 'warn' : 'info', ...detail }); } catch {}
  };
  const failure = code => Object.assign(new Error(code), { code });
  async function guard(page) {
    if (page.isClosed?.()) throw failure('navigation_page_closed');
    if (budget.timeout(page, 1) <= 0) throw failure('navigation_budget_exhausted');
    await lease.wait(page);
    lease.assert(page);
  }
  async function pause(page, min, max) {
    const ms = integer(min, max);
    let remaining = ms;
    while (remaining > 0) {
      await guard(page);
      const chunk = Math.min(remaining, 500, budget.timeout(page, remaining));
      if (chunk <= 0) throw failure('navigation_budget_exhausted');
      await sleep(chunk);
      remaining -= chunk;
    }
    await guard(page);
    return ms;
  }
  async function waitRandom(minMs, maxMs) {
    const ms = integer(minMs, maxMs);
    await sleep(ms);
    return ms;
  }
  function chooseFlow() {
    const ticket = integer(0, 99);
    let end = 0;
    return FLOW_WEIGHTS.findIndex(weight => (end += weight) > ticket) + 1;
  }
  function shuffleFields() {
    const fields = [...FIELDS];
    for (let i = fields.length - 1; i > 0; i--) {
      const j = integer(0, i);
      [fields[i], fields[j]] = [fields[j], fields[i]];
    }
    return fields;
  }
  async function scrollPage(page, { count = integer(1, 4) } = {}) {
    const total = Math.max(1, Math.min(4, Math.floor(count)));
    const moves = [];
    for (let i = 0; i < total; i++) {
      if (i) await pause(page, 1500, 5500);
      await guard(page);
      const deltaY = integer(0, 99) < 30 ? -integer(90, 220) : integer(180, 620);
      await page.mouse.wheel({ deltaY });
      moves.push(deltaY);
    }
    return moves;
  }
  async function scrollFor(page, minMs, maxMs) {
    const duration = integer(minMs, maxMs), until = clock() + duration;
    const count = integer(1, 4);
    for (let i = 0; i < count && clock() < until; i++) {
      await scrollPage(page, { count: 1 });
      const remaining = until - clock();
      if (i < count - 1 && remaining >= 1500) await pause(page, 1500, Math.min(5500, remaining));
      else break;
    }
    const remaining = until - clock();
    if (remaining > 0) await pause(page, remaining, remaining);
    return duration;
  }
  async function typeText(page, selector, text, { valueMatches = (actual, expected) => actual === expected } = {}) {
    await guard(page);
    const ownHandle = typeof selector === 'string';
    const deadline = clock() + budget.timeout(page, ROUTE_CONTROL_TIMEOUT_MS);
    const timeLeft = () => {
      const ms = budget.timeout(page, deadline - clock());
      if (ms <= 0) throw failure('navigation_budget_exhausted');
      return ms;
    };
    const handle = ownHandle ? await page.waitForSelector(selector, { visible: true, timeout: timeLeft() }) : selector;
    if (!handle) throw failure('navigation_input_absent');
    try {
      const ready = await readiness.waitElement(page, handle, { timeoutMs: timeLeft(), stableMs: 120, pollMs: 60 });
      if (!ready.ok) throw failure('navigation_input_not_ready');
      await guard(page);
      await handle.click({ clickCount: 3 });
      if (!await handle.evaluate(el => document.activeElement === el)) throw failure('navigation_input_focus_lost');
      await page.keyboard.down('Control');
      try { await page.keyboard.press('A'); } finally { await page.keyboard.up('Control'); }
      await page.keyboard.press('Backspace');
      for (const character of String(text ?? '')) {
        await guard(page);
        if (!await handle.evaluate(el => document.activeElement === el)) throw failure('navigation_input_focus_lost');
        await handle.type(character, { delay: integer(45, 140) });
      }
      const actual = await handle.evaluate(el => el.value ?? el.textContent ?? '');
      if (!await valueMatches(actual, String(text ?? ''))) throw failure('navigation_input_value_unconfirmed');
      return { ok: true, length: String(text ?? '').length };
    } finally { if (ownHandle) await handle.dispose(); }
  }
  async function goto(page, pathname) {
    await guard(page);
    await page.goto(new URL(pathname, origin).href, { waitUntil: 'domcontentloaded', timeout: budget.timeout(page, 120000) });
    await guard(page);
    await page.waitForFunction(() => document.readyState !== 'loading' && !!document.body, { timeout: budget.timeout(page, 120000) });
  }
  // Semantic paths and accessible names; no generated Facebook CSS classes.
  // Only return fixed labels. Never persist listing IDs, search terms or query strings.
  function routeState(page) {
    try {
      const url = new URL(page.url());
      if (url.origin !== origin) return 'other';
      const pathname = url.pathname.replace(/\/$/, '');
      if (pathname === CREATE_PATH) return 'item';
      if (pathname === '/marketplace/create') return 'chooser';
      if (pathname === '/marketplace') return 'marketplace';
    } catch {}
    return 'other';
  }

  async function action(page, descriptor, { optional = false, acceptOpenItem = false } = {}) {
    const started = clock(), timeout = budget.timeout(page, ROUTE_CONTROL_TIMEOUT_MS);
    while (clock() - started < timeout) {
      await guard(page);
      if (clock() - started >= timeout) break;
      if (acceptOpenItem && routeState(page) === 'item') return 'already_open';
      const handle = await page.evaluateHandle(({ paths = [], labels = [], card = false, input = false }) => {
        const norm = value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/^\+\s*/, '').replace(/\s+/g, ' ').trim();
        const selector = input ? 'input' : 'a,[role="link"],button,[role="button"]';
        const found = [];
        for (const el of document.querySelectorAll(selector)) {
          const rect = el.getBoundingClientRect(), style = getComputedStyle(el);
          if (rect.width < 2 || rect.height < 2 || style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0 || el.disabled || el.getAttribute('aria-disabled') === 'true' || el.closest('[aria-hidden="true"],[hidden],[inert]') || el.target === '_blank') continue;
          let pathname = '';
          try { const url = new URL(el.getAttribute('href'), location.href); if (url.origin === location.origin) pathname = url.pathname.replace(/\/$/, '') || '/'; } catch {}
          const name = norm(el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.innerText || el.textContent);
          const matches = card ? /^\/marketplace\/item\/[^/]+$/.test(pathname) : paths.includes(pathname) || labels.some(label => norm(label) === name);
          if (!matches) continue;
          const inViewport = rect.bottom > 0 && rect.top < innerHeight && rect.right > 0 && rect.left < innerWidth;
          if (card && !inViewport) continue;
          found.push({ el, inViewport });
        }
        return (found.find(row => row.inViewport) || found[0])?.el || null;
      }, descriptor);
      try {
        const element = handle.asElement();
        if (element) {
          const ready = await readiness.waitElement(page, element, { timeoutMs: Math.min(600, Math.max(0, timeout - (clock() - started))), stableMs: 120, pollMs: 60 });
          if (ready.ok) {
            await guard(page);
            if (clock() - started >= timeout) break;
            await element.click();
            return true;
          }
        }
      } finally { await handle.dispose(); }
      const remaining = timeout - (clock() - started);
      if (remaining > 0) await pause(page, Math.min(100, remaining), Math.min(100, remaining));
    }
    if (acceptOpenItem && routeState(page) === 'item') return 'already_open';
    if (optional) return false;
    const error = failure('navigation_menu_or_card_absent');
    error.navigationTarget = descriptor.card ? 'listing_card' : (descriptor.paths?.[0] || descriptor.labels?.[0] || 'menu');
    throw error;
  }
  async function waitRoute(page, paths) {
    await page.waitForFunction(paths => document.readyState !== 'loading' && paths.some(path => location.pathname.replace(/\/$/, '') === path), { timeout: budget.timeout(page, 120000) }, paths);
    await guard(page);
  }
  async function marketplace(page) {
    await action(page, { paths: ['/marketplace'], labels: ['Marketplace'] });
    await waitRoute(page, ['/marketplace']);
  }
  async function createItem(page) {
    await action(page, { paths: ['/marketplace/create'], labels: ['Criar novo classificado', 'Criar classificado', 'Create new listing'] });
    const step = await action(page, { paths: [CREATE_PATH], labels: ['Item para venda', 'Item for sale'] }, { acceptOpenItem: true });
    await waitRoute(page, [CREATE_PATH]);
    return step === 'already_open' ? step : 'chooser';
  }
  const fatal = error => /^(?:interaction_without_healthy_proxy_turn|navigation_page_closed|navigation_budget_exhausted)$/.test(error?.code || '') || /Target closed|Session closed|detached Frame|browser has disconnected/i.test(error?.message || '');
  async function prePublish(page, options = {}) {
    const flow = chooseFlow();
    emit(options, 'navigation_flow', { flow });
    try {
      if (flow === 7) { await goto(page, CREATE_PATH); return { flow, fallback: false }; }
      await goto(page, [1, 5, 6].includes(flow) ? '/' : '/marketplace');
      if (flow === 1) {
        await scrollPage(page);
        if (integer(0, 99) < 50) await action(page, { labels: ['Ver mais', 'See more'] }, { optional: true });
        await marketplace(page);
        await scrollPage(page);
      } else if (flow === 5 || flow === 6) {
        await action(page, { paths: flow === 5 ? ['/friends'] : ['/reel', '/reels'], labels: flow === 5 ? ['Amigos', 'Friends'] : ['Reels'] });
        await waitRoute(page, flow === 5 ? ['/friends'] : ['/reel', '/reels']);
        if (flow === 5) await scrollPage(page);
        await pause(page, flow === 5 ? 4000 : 5000, flow === 5 ? 7000 : 8000);
        await marketplace(page);
      } else {
        await scrollPage(page);
        if (flow === 3) {
          await action(page, { card: true });
          await page.waitForFunction(() => document.readyState !== 'loading' && /^\/marketplace\/item\//.test(location.pathname), { timeout: budget.timeout(page, 120000) });
          await pause(page, 6000, 12000);
          await goto(page, '/marketplace');
        } else if (flow === 4) {
          await action(page, { input: true, labels: ['Pesquisar no Marketplace', 'Search Marketplace'] });
          const input = await page.evaluateHandle(() => document.activeElement);
          const term = SEARCH_ITEMS[integer(0, SEARCH_ITEMS.length - 1)];
          try { await typeText(page, input.asElement(), term); } finally { await input.dispose(); }
          await guard(page);
          await page.keyboard.press('Enter');
          await page.waitForFunction(term => document.readyState !== 'loading' && (/\/search\/?$/.test(location.pathname) || new URLSearchParams(location.search).get('query') === term), { timeout: budget.timeout(page, 120000) }, term);
          await scrollFor(page, 6000, 10000);
        }
      }
      const via = await createItem(page);
      emit(options, 'item_route_reached', { flow, via });
      return { flow, fallback: false };
    } catch (error) {
      if (fatal(error)) throw error;
      emit(options, 'navigation_warning', { flow, reason: 'pre_publish_fallback', atPage: routeState(page), target: error.navigationTarget || null, cause: String(error.code || error.name || 'navigation_failed').slice(0, 80) });
      await goto(page, CREATE_PATH);
      return { flow, fallback: true };
    }
  }
  async function fillFields(actions, { onEvent } = {}) {
    const order = shuffleFields();
    for (const field of order) if (typeof actions[field] !== 'function') throw new TypeError('missing_compose_action:' + field);
    emit({ onEvent }, 'compose_field_order', { order });
    for (const field of order) await actions[field]();
    return order;
  }
  async function beforeRenewal(page, options = {}) {
    try {
      await goto(page, integer(0, 1) ? '/' : '/marketplace');
      await scrollPage(page, { count: 1 });
      emit(options, 'renew_navigation_ready');
      return { ok: true };
    } catch (error) {
      if (fatal(error)) throw error;
      emit(options, 'navigation_warning', { reason: 'renew_prelude_skipped' });
      return { ok: false, skipped: true };
    }
  }
  // Caller closes only Aba 1 after this returns; confirmed publication remains
  // confirmed even if this optional tail cannot finish. No ID task starts here.
  async function postPublish(page, { confirmed = false, ...options } = {}) {
    if (!confirmed) return { skipped: true, reason: 'publication_unconfirmed' };
    const choice = integer(0, 2);
    emit(options, 'post_publish_navigation', { choice: ['A', 'B', 'C'][choice] });
    try {
      if (choice === 0) await pause(page, 8000, 15000);
      else {
        await goto(page, choice === 1 ? '/marketplace/you/selling' : '/');
        await scrollFor(page, 12000, choice === 1 ? 20000 : 18000);
      }
      return { ok: true, choice: ['A', 'B', 'C'][choice] };
    } catch (error) {
      emit(options, 'navigation_warning', { reason: 'post_publish_tail_skipped' });
      return { ok: false, skipped: true, choice: ['A', 'B', 'C'][choice] };
    }
  }
  return { waitRandom, scrollPage, typeText, chooseFlow, shuffleFields, fillFields, prePublish, postPublish, beforeRenewal };
}

module.exports = { FLOW_WEIGHTS, FIELDS, SEARCH_ITEMS, createNavigationFlow, ...createNavigationFlow() };
