'use strict';

// Navigation on an already leased work tab. This module never opens a browser,
// restores cookies, publishes, acquires a chair or changes request interception.
const lease = require('./interactionLease');
const budget = require('./interactionBudget');
const readiness = require('./interactionReadiness');
const cadence = require('./uiCadence');
const { AsyncLocalStorage } = require('node:async_hooks');

const FLOW_WEIGHTS = Object.freeze([18, 18, 15, 12, 8, 10, 5, 6, 4, 4]);
const FIELDS = Object.freeze(['photos', 'title', 'price', 'category', 'condition', 'description']);
const SEARCH_ITEMS = Object.freeze(['sofa', 'geladeira', 'bicicleta', 'mesa', 'celular', 'tv', 'fogao', 'guarda roupa', 'cadeira', 'microondas']);
const CREATE_PATH = '/marketplace/create/item';
const ROUTE_CONTROL_TIMEOUT_MS = 30000;
const INPUT_CONTROL_TIMEOUT_MS = 18000;
const ROUTE_BUDGET_MS = 480_000;

// Route selection, an open path and a usable form are three different facts.
function formEvidence(route, ready, recovery = false) {
  const flow = Number.isInteger(route?.flow) && route.flow >= 1 && route.flow <= FLOW_WEIGHTS.length ? route.flow : null;
  let result = 'unconfirmed';
  if (ready === true) {
    if (recovery) result = 'recovery';
    else if (route?.retry === true) result = 'retry';
    else if (flow && route.fallback === true) result = 'fallback';
    else if (flow && route.fallback === false) result = flow === 7 ? 'direct' : 'menu';
  }
  return { step: 'robe_form_result', flow, result, ready: ready === true };
}

function createNavigationFlow({ random = Math.random, sleep = ms => new Promise(r => setTimeout(r, ms)), clock = Date.now, baseUrl = 'https://www.facebook.com' } = {}) {
  const origin = new URL(baseUrl).origin;
  const scopes = new AsyncLocalStorage();
  function checkScope() {
    const scope = scopes.getStore();
    scope?.signal?.throwIfAborted();
    if (scope?.allowed && !scope.allowed()) throw failure('navigation_scope_lost');
    if (scope?.deadlineAt <= clock()) throw failure('navigation_budget_exhausted');
  }
  function navigationTimeLeft(page, ms) {
    const scope = scopes.getStore();
    const now = clock();
    return Math.max(0, Math.min(ms, budget.timeout(page, Infinity) - (scope?.reserveMs || 0),
      (scope?.deadlineAt ?? Infinity) - now));
  }
  async function scoped(page, options, action) {
    const inherited = scopes.getStore();
    const timeoutMs = Number(options.timeoutMs);
    const deadlineAt = Math.min(inherited?.deadlineAt ?? Infinity, Number(options.deadlineAt) || Infinity,
      timeoutMs > 0 ? clock() + timeoutMs : Infinity);
    const controller = new AbortController();
    const signals = [controller.signal, inherited?.signal, options.signal].filter(Boolean);
    const signal = signals.length > 1 ? AbortSignal.any(signals) : controller.signal;
    let timer, onAbort;
    try {
      const canceled = new Promise((_, reject) => {
        onAbort = () => reject(signal.reason || failure('navigation_canceled'));
        signal.addEventListener('abort', onAbort, { once: true });
        if (signal.aborted) onAbort();
        if (Number.isFinite(deadlineAt)) timer = setTimeout(() => controller.abort(failure('navigation_budget_exhausted')), Math.max(0, deadlineAt - clock()));
      });
      return await scopes.run({ signal, deadlineAt, reserveMs: options.reserveMs ?? inherited?.reserveMs,
        allowed: options.allowed || inherited?.allowed, onEvent: options.onEvent || inherited?.onEvent },
        () => Promise.race([canceled, Promise.resolve().then(() => { checkScope(); return action(); })]));
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      controller.abort(failure('navigation_scope_finished'));
    }
  }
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
    checkScope();
    if (page.isClosed?.()) throw failure('navigation_page_closed');
    if (navigationTimeLeft(page, 1) <= 0) throw failure('navigation_budget_exhausted');
    await lease.wait(page, { timeoutMs: navigationTimeLeft(page, 30000) });
    checkScope();
    lease.assert(page);
  }
  async function pause(page, min, max, paced = true) {
    const bounds = paced ? cadence.range(min, max) : { min, max };
    const available = navigationTimeLeft(page, Infinity);
    if (available < bounds.min) throw failure('ui_cadence_budget_insufficient');
    const ms = integer(bounds.min, Math.min(bounds.max, available));
    if (navigationTimeLeft(page, ms) < ms) throw failure('ui_cadence_budget_insufficient');
    let remaining = ms;
    while (remaining > 0) {
      await guard(page);
      const chunk = Math.min(remaining, 250, navigationTimeLeft(page, remaining));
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
  async function readingPause(page) {
    const left=navigationTimeLeft(page,Infinity),reserve=30000;
    if(left<15000+reserve)return 0;
    const ms=integer(15000,Math.min(90000,left-reserve));
    const options={onEvent:scopes.getStore()?.onEvent};
    emit(options,'reading_pause_start',{durationMs:ms});
    await pause(page,ms,ms,false);
    emit(options,'reading_pause_done',{durationMs:ms});
    return ms;
  }
  async function scrollPage(page, { count = integer(1, 4) } = {}) {
    const total = Math.max(1, Math.min(4, Math.floor(count)));
    const moves = [];
    for (let i = 0; i < total; i++) {
      if (i) {
        const left = navigationTimeLeft(page, Infinity);
        if (left < 45000) break;
        await readingPause(page);
      }
      await guard(page);
      const deltaY = integer(0, 99) < 30 ? -integer(90, 220) : integer(180, 620);
      const weights=[1,2,3,3,2,1];let sent=0;
      for(let n=0;n<weights.length;n++){
        await guard(page);
        const part=n===weights.length-1?deltaY-sent:Math.round(deltaY*weights[n]/12);
        await page.mouse.wheel({deltaY:part});sent+=part;
        if(n<weights.length-1)await pause(page,100,180,false);
      }
      moves.push(deltaY);
    }
    return moves;
  }
  async function scrollFor(page, minMs, maxMs) {
    const bounds = cadence.range(minMs, maxMs);
    const duration = integer(bounds.min, bounds.max), until = clock() + duration;
    const count = integer(1, 4);
    for (let i = 0; i < count && clock() < until; i++) {
      await scrollPage(page, { count: 1 });
      const remaining = until - clock();
      const gap = cadence.range(1500, 5500);
      if (i < count - 1 && remaining >= gap.min) await pause(page, gap.min, Math.min(gap.max, remaining), false);
      else break;
    }
    const remaining = until - clock();
    if (remaining > 0) await pause(page, remaining, remaining, false);
    return duration;
  }
  async function typeText(page, selector, text, { valueMatches = (actual, expected) => actual === expected } = {}) {
    await guard(page);
    const ownHandle = typeof selector === 'string';
    const deadline = clock() + navigationTimeLeft(page, INPUT_CONTROL_TIMEOUT_MS);
    const timeLeft = () => {
      const ms = navigationTimeLeft(page, deadline - clock());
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
      await require('./humanTyping').type(page,String(text??''),{
        random,clock,sleep,allowTypo:true,typoChance:.05,signal:scopes.getStore()?.signal,
        guard:()=>{checkScope();lease.assert(page);},
        beforeKey:async()=>{await guard(page);if(!await handle.evaluate(el=>document.activeElement===el))throw failure('navigation_input_focus_lost');},
        write:character=>handle.type(character,{delay:0}),
        onEvent:row=>emit({onEvent:scopes.getStore()?.onEvent},row.event,row)
      });
      const actual = await handle.evaluate(el => el.value ?? el.textContent ?? '');
      if (!await valueMatches(actual, String(text ?? ''))) throw failure('navigation_input_value_unconfirmed');
      return { ok: true, length: String(text ?? '').length };
    } finally { if (ownHandle) await handle.dispose(); }
  }
  async function goto(page, pathname) {
    await guard(page);
    await page.goto(new URL(pathname, origin).href, { waitUntil: 'domcontentloaded', timeout: Math.max(1, navigationTimeLeft(page, 120000)) });
    await guard(page);
    await page.waitForFunction(() => document.readyState !== 'loading' && !!document.body, { timeout: Math.max(1, navigationTimeLeft(page, 120000)) });
    if(/^\/reels?(?:\/|$)/.test(new URL(pathname,origin).pathname))await pause(page,1000,2000,false);
    else await readingPause(page);
  }
  // Only fixed tags go to logs. No URLs, search parameters, profile or listing ids.
  function routeState(page) {
    try {
      const url = new URL(page.url());
      const sameSite = origin === 'https://www.facebook.com' && url.origin === 'https://web.facebook.com';
      if ((url.origin !== origin && !sameSite) || url.username || url.password) return 'other';
      const path = url.pathname.replace(/\/+$/, '');
      if (/^\/(?:login|checkpoint|two_step_verification|auth_platform|recover|security)(?:\.php|\/|$)/i.test(path)) return 'restricted';
      if (path === CREATE_PATH) return 'item';
      if (path === '/marketplace/create') return 'chooser';
      if (path === '/marketplace') return 'marketplace';
      if (path.startsWith('/marketplace/create/')) return 'other_composer';
      if (path.startsWith('/marketplace/')) return 'marketplace_subpage';
      if (!path || path === '/home.php') return 'home';
      return 'other_same_origin';
    } catch { return 'other'; }
  }

  function requireUnrestricted(page) {
    if (routeState(page) === 'restricted') throw failure('navigation_restricted');
  }

  // A chooser can mount the form in place. Accept this only on the creation
  // screen, with the same real controls and stability criteria used by Robe.
  async function mountedForm(page, remaining) {
    if (routeState(page) !== 'chooser' || remaining < 1200 || typeof page.evaluate !== 'function') return false;
    const present = await page.evaluate(() => !!document.querySelector('input[type="file"]')).catch(error => {
      if (/Execution context was destroyed|Cannot find context with specified id/i.test(error.message)) return false;
      throw error;
    });
    if (present !== true) return false;
    const result = await require('./composerReadiness').wait(page, {
      timeoutMs: Math.min(1600, remaining), vehicle: false
    });
    await guard(page);
    return result.ok === true && routeState(page) === 'chooser';
  }

  async function waitItemDestination(page) {
    // The final form readiness check in robe.js is mandatory on every path.
    if (typeof page.url !== 'function') return waitRoute(page, [CREATE_PATH]);
    const started = clock(), timeout = navigationTimeLeft(page, 20000);
    while (clock() - started < timeout) {
      await guard(page);
      requireUnrestricted(page);
      if (routeState(page) === 'item') return 'item';
      if (await mountedForm(page, timeout - (clock() - started))) return 'embedded';
      const left = timeout - (clock() - started);
      if (left > 0) await pause(page, Math.min(250, left), Math.min(250, left), false);
    }
    const error = failure('navigation_form_transition_unconfirmed');
    error.navigationTarget = CREATE_PATH;
    throw error;
  }

  async function action(page, descriptor, { optional = false, acceptOpenItem = false } = {}) {
    const started = clock(), timeout = navigationTimeLeft(page, ROUTE_CONTROL_TIMEOUT_MS);
    while (clock() - started < timeout) {
      await guard(page);
      if (clock() - started >= timeout) break;
      requireUnrestricted(page);
      if (typeof page.url === 'function' && routeState(page) === 'other') throw failure('navigation_origin_unconfirmed');
      if (acceptOpenItem && routeState(page) === 'item') return 'already_open';
      if (acceptOpenItem && await mountedForm(page, timeout - (clock() - started))) return 'embedded';
      const handle = await page.evaluateHandle(({ paths = [], labels = [], card = false, input = false, itemChoice = false }) => {
        const norm = value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/^\+\s*/, '').replace(/\s+/g, ' ').trim();
        const selector = input ? 'input' : 'a,[role="link"],button,[role="button"]' + (itemChoice ? ',[role="menuitem"],[role="option"]' : '');
        const found = [];
        for (const el of document.querySelectorAll(selector)) {
          const rect = el.getBoundingClientRect(), style = getComputedStyle(el);
          if (rect.width < 2 || rect.height < 2 || style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0 || el.disabled || el.getAttribute('aria-disabled') === 'true' || el.closest('[aria-hidden="true"],[hidden],[inert]') || el.target === '_blank') continue;
          let pathname = '';
          const href = el.getAttribute('href');
          if (href) {
            try {
              const url = new URL(href, location.href);
              if (url.origin !== location.origin || url.username || url.password) continue;
              pathname = url.pathname.replace(/\/+$/, '') || '/';
            } catch { continue; }
          }
          const name = norm(el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.innerText || el.textContent);
          let matches = card ? /^\/marketplace\/item\/[^/]+$/.test(pathname) : paths.includes(pathname) || labels.some(label => norm(label) === name);
          if (itemChoice) {
            // A card may have a separate heading and description. A contradictory
            // destination wins over the name; never click a vehicle or housing link.
            if (href && href !== '#' && !paths.includes(pathname)) continue;
            const refs = (el.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean);
            const labelled = refs.map(id => document.getElementById(id)?.textContent || '').join(' ');
            const titles = [labelled, el.getAttribute('aria-label'), el.querySelector('h1,h2,h3,h4,[role="heading"]')?.innerText,
              (el.innerText || '').split(/\r?\n/).find(s => s.trim())].map(norm);
            matches = matches || labels.some(label => titles.includes(norm(label)));
          }
          if (!matches) continue;
          const inViewport = rect.bottom > 0 && rect.top < innerHeight && rect.right > 0 && rect.left < innerWidth;
          if (card && !inViewport) continue;
          found.push({ el, inViewport });
        }
        if (itemChoice) {
          const dialog = found.filter(row => row.el.closest('[role="dialog"],[aria-modal="true"]'));
          const scope = dialog.length ? dialog : found;
          const visible = scope.filter(row => row.inViewport);
          const candidates = visible.length ? visible : scope;
          return candidates.length === 1 ? candidates[0].el : null;
        }
        return (found.find(row => row.inViewport) || found[0])?.el || null;
      }, { ...descriptor, itemChoice: acceptOpenItem }).catch(error => {
        if (/Execution context was destroyed|Cannot find context with specified id/i.test(error.message)) return null;
        throw error;
      });
      if (!handle) { await pause(page, 800, 800, false); continue; }
      try {
        const element = handle.asElement();
        if (element) {
          const ready = await readiness.waitElement(page, element, { timeoutMs: Math.min(600, Math.max(0, timeout - (clock() - started))), stableMs: 120, pollMs: 60 });
          if (ready.ok) {
            await pause(page, 250, 700);
            await guard(page);
            requireUnrestricted(page);
            if (acceptOpenItem && typeof element.evaluate === 'function') {
              // Follow the verified item link as a document in this work tab.
              // A SPA click can otherwise leave the seller footer underneath
              // the modal. Never reload a form after editing has started.
              const destination = await element.evaluate((node, expected) => {
                if (!node.isConnected || node.closest('[inert],[hidden],[aria-hidden="true"],[aria-disabled="true"]') ||
                    !node.matches('a[href]') || node.target === '_blank' || node.hasAttribute('download')) return null;
                const url = new URL(node.href, location.href);
                if (url.origin !== location.origin || url.username || url.password || url.pathname.replace(/\/+$/, '') !== expected) return null;
                if (document.querySelector('input[type=password],input[autocomplete="one-time-code"],iframe[src*="captcha"]')) return null;
                return url.href;
              }, CREATE_PATH);
              if (destination && new URL(destination).origin === new URL(page.url()).origin &&
                  ['chooser','marketplace','marketplace_subpage'].includes(routeState(page))) {
                await goto(page, destination);
                return 'chooser_document';
              }
            }
            await element.click();
            return true;
          }
        }
      } finally { await handle.dispose().catch(() => {}); }
      const remaining = timeout - (clock() - started);
      if (remaining > 0) await pause(page, Math.min(800, remaining), Math.min(800, remaining), false);
    }
    if (acceptOpenItem && routeState(page) === 'item') return 'already_open';
    if (optional) return false;
    const error = failure('navigation_menu_or_card_absent');
    error.navigationTarget = descriptor.card ? 'listing_card' : (descriptor.paths?.[0] || descriptor.labels?.[0] || 'menu');
    throw error;
  }
  async function waitRoute(page, paths) {
    await page.waitForFunction(paths => document.readyState !== 'loading' && paths.some(path => location.pathname.replace(/\/$/, '') === path), { timeout: Math.max(1, navigationTimeLeft(page, 120000)) }, paths);
    await guard(page);
  }
  async function marketplace(page) {
    await action(page, { paths: ['/marketplace'], labels: ['Marketplace'] });
    await waitRoute(page, ['/marketplace']);
  }
  async function createItem(page) {
    await action(page, { paths: ['/marketplace/create'], labels: ['Criar novo classificado', 'Criar classificado', 'Create new listing'] });
    const step = await action(page, { paths: [CREATE_PATH], labels: ['Item para venda', 'Item for sale'] }, { acceptOpenItem: true });
    if (step === 'embedded') return step;
    const at = await waitItemDestination(page);
    return at === 'embedded' ? at : ['already_open','chooser_document'].includes(step) ? step : 'chooser';
  }
  const fatal = error => /^(?:navigation_restricted|interaction_without_healthy_proxy_turn|navigation_page_closed|navigation_budget_exhausted|navigation_scope_lost|navigation_canceled|robe_cycle_watchdog)$/.test(error?.code || '') || /Target closed|Session closed|detached Frame|browser has disconnected/i.test(error?.message || '');
  async function runOrganicEngagement(page, flow, state) {
    const trace = (action, outcome) => emit({onEvent:scopes.getStore()?.onEvent}, 'organic_engagement', {action,outcome,confirmed:false});
    try {
      await guard(page);
      const pathname = await page.evaluate(() => location.pathname).catch(() => '');
      await guard(page);
      if (/^\/friends/.test(pathname)) {
        if (state.friends >= 1 || integer(0, 999) >= 10) return;
        await guard(page);
        checkScope();
        trace('friend','attempted');
        const clickedFriend = await page.evaluate(() => {
          const isVis = el => {
            const r = el.getBoundingClientRect(), s = getComputedStyle(el);
            return r.width > 10 && r.height > 10 && r.top >= 60 && r.bottom <= innerHeight - 40 &&
              s.display !== 'none' && s.visibility !== 'hidden' && !el.disabled && el.getAttribute('aria-disabled') !== 'true';
          };
          const btns = Array.from(document.querySelectorAll('[role="button"]')).filter(el => {
            const lbl = (el.getAttribute('aria-label') || el.innerText || '').trim();
            return /^(Adicionar|Add friend)/i.test(lbl) && !/(Cancelar|Cancel|Remover|Remove)/i.test(lbl) && isVis(el);
          });
          if (!btns.length) return false;
          const target = btns[Math.floor(Math.random() * Math.min(btns.length, 4))];
          target.scrollIntoView({ behavior: 'smooth', block: 'center' });
          target.click();
          return true;
        }).catch(() => false);
        trace('friend',clickedFriend?'clicked':'not_found');
        await guard(page);
        if (clickedFriend) {
          state.friends++;
          await pause(page, 1500, 3200);
        }
        return;
      }
      const isReel = /^\/reels?/.test(pathname) || [6, 9].includes(flow);
      const isFeed = pathname === '/' || pathname === '/home.php' || [1, 7, 8].includes(flow);
      if (!isReel && !isFeed) return;
      if (state.likes >= 2 || integer(0, 99) >= 30) return;
      await guard(page);
      checkScope();
      trace('like','attempted');
      const liked = await page.evaluate(isReelMode => {
        const isVis = el => {
          const r = el.getBoundingClientRect(), s = getComputedStyle(el);
          return r.width > 10 && r.height > 10 && r.top >= 40 && r.bottom <= innerHeight - 30 &&
            s.display !== 'none' && s.visibility !== 'hidden' && !el.disabled && el.getAttribute('aria-disabled') !== 'true';
        };
        let candidates = [];
        if (isReelMode) {
          candidates = Array.from(document.querySelectorAll('[role="button"][aria-label]')).filter(el => {
            const lbl = el.getAttribute('aria-label') || '';
            return /^Curtir/i.test(lbl) && el.getAttribute('aria-pressed') !== 'true' && isVis(el);
          });
        } else {
          candidates = Array.from(document.querySelectorAll('div[data-ad-rendering-role="like_button"]'))
            .map(m => m.closest('[role="button"]'))
            .filter(el => el && el.getAttribute('aria-pressed') !== 'true' && !/(Desfazer|Remover|Unlike)/i.test(el.getAttribute('aria-label') || '') && isVis(el));
        }
        if (!candidates.length) return false;
        const btn = candidates[Math.floor(Math.random() * Math.min(candidates.length, 3))];
        btn.scrollIntoView({ behavior: 'smooth', block: 'center' });
        btn.click();
        return true;
      }, isReel).catch(() => false);
      trace('like',liked?'clicked':'not_found');
      await guard(page);
      if (!liked) return;
      state.likes++;
      await pause(page, 1400, 3000);
      if (state.shares < 1 && integer(0, 999) < 35) {
        await guard(page);
        checkScope();
        trace('share_open','attempted');
        const openedShare = await page.evaluate(isReelMode => {
          const isVis = el => {
            const r = el.getBoundingClientRect(), s = getComputedStyle(el);
            return r.width > 10 && r.height > 10 && r.top >= 40 && r.bottom <= innerHeight - 30 &&
              s.display !== 'none' && s.visibility !== 'hidden';
          };
          let btns = [];
          if (isReelMode) {
            btns = Array.from(document.querySelectorAll('[role="button"][aria-label^="Compartilhar"]')).filter(isVis);
          } else {
            btns = Array.from(document.querySelectorAll('div[data-ad-rendering-role="share_button"]'))
              .map(m => m.closest('[role="button"]'))
              .filter(el => el && isVis(el));
          }
          if (!btns.length) return false;
          const sBtn = btns[0];
          sBtn.scrollIntoView({ behavior: 'smooth', block: 'center' });
          sBtn.click();
          return true;
        }, isReel).catch(() => false);
        trace('share_open',openedShare?'clicked':'not_found');
        await guard(page);
        if (openedShare) {
          await pause(page, 1800, 3200);
          await guard(page);
          checkScope();
          trace('share_now','attempted');
          const sharedNow = await page.evaluate(() => {
            const btn = Array.from(document.querySelectorAll('[role="button"][aria-label="Compartilhar agora"]'))
              .find(el => {
                const r = el.getBoundingClientRect();
                return r.width > 20 && r.height > 20 && !el.disabled && el.getAttribute('aria-disabled') !== 'true';
              });
            if (!btn) return false;
            btn.click();
            return true;
          }).catch(() => false);
          trace('share_now',sharedNow?'clicked':'not_found');
          await guard(page);
          if (sharedNow) {
            state.shares++;
            await pause(page, 1500, 2800);
          } else {
            await guard(page);
            await page.keyboard.press('Escape').catch(() => {});
            await guard(page);
          }
        }
      }
    } catch (error) {
      emit({onEvent:scopes.getStore()?.onEvent}, 'navigation_warning', {reason:scopes.getStore()?.signal?.aborted?'organic_engagement_canceled':'organic_engagement_failed'});
      if(scopes.getStore()?.signal?.aborted||fatal(error))throw error;
    }
  }

  async function browseFlow(page, flow, options = {}) {
    await guard(page);
    requireUnrestricted(page);
    if ([1, 7, 8].includes(flow)) {
      await goto(page, '/');
      await scrollPage(page);
      if (flow === 1 && integer(0, 99) < 50) await action(page, { labels: ['Ver mais', 'See more'] }, { optional: true });
      return;
    }
    if (flow === 5) {
      await goto(page, '/');
      await action(page, { paths: ['/friends'], labels: ['Amigos', 'Friends'] });
      await waitRoute(page, ['/friends']);
      await scrollPage(page);
      await pause(page, 4000, 7000);
      return;
    }
    if (flow === 6 || flow === 9) {
      await goto(page, flow === 9 ? '/reels' : '/reel');
      await pause(page,5000,8000,false);
      await scrollPage(page,{count:1});
      return;
    }
    await goto(page, '/marketplace');
    await scrollPage(page);
    if (flow === 3 || flow === 10) {
      const count = flow === 10 ? integer(1, 2) : 1;
      for (let i = 0; i < count; i++) {
        await action(page, { card: true });
        await page.waitForFunction(() => document.readyState !== 'loading' && /^\/marketplace\/item\//.test(location.pathname), { timeout: Math.max(1, navigationTimeLeft(page, 120000)) });
        await pause(page, 8000, 16000);
        await goto(page, '/marketplace');
        if (i + 1 < count) await scrollPage(page);
      }
    } else if (flow === 4) {
      await action(page, { input: true, labels: ['Pesquisar no Marketplace', 'Search Marketplace'] });
      const input = await page.evaluateHandle(() => document.activeElement);
      const term = SEARCH_ITEMS[integer(0, SEARCH_ITEMS.length - 1)];
      try { await typeText(page, input.asElement(), term); } finally { await input.dispose(); }
      await guard(page);
      await page.keyboard.press('Enter');
      await page.waitForFunction(term => document.readyState !== 'loading' && (/\/search\/?$/.test(location.pathname) || new URLSearchParams(location.search).get('query') === term), { timeout: Math.max(1, navigationTimeLeft(page, 120000)) }, term);
      await scrollFor(page, 6000, 10000);
    }
    if (options.extended === true && flow === 2) {
      await scrollPage(page);
    }
  }
  async function prePublish(page, options = {}) {
    const flow = chooseFlow();
    emit(options, 'navigation_flow', { flow });
    try {
      if (flow === 7) {
        await scoped(page, { timeoutMs: ROUTE_BUDGET_MS, ...options }, () => goto(page, CREATE_PATH));
        return { flow, fallback: false };
      }
      // Optional browsing cannot consume the time reserved for the real form,
      // typing and publication confirmation. The authority deadline is intact.
      const via = await scoped(page, { timeoutMs: ROUTE_BUDGET_MS, ...options, reserveMs: 150000 }, async () => {
        await browseFlow(page, flow, options);
        if ([1, 5, 6, 8, 9].includes(flow)) await marketplace(page);
        return createItem(page);
      });
      emit(options, 'item_route_reached', { flow, via, formConfirmed: false });
      return { flow, fallback: false };
    } catch (error) {
      if (fatal(error)) throw error;
      requireUnrestricted(page);
      if (routeState(page) === 'item' && error.navigationTarget === CREATE_PATH) {
        emit(options, 'item_route_reached', { flow, via: 'already_open', formConfirmed: false });
        return { flow, fallback: false };
      }
      emit(options, 'navigation_warning', { flow, reason: 'pre_publish_fallback', atPage: routeState(page), target: error.navigationTarget || null, cause: String(error.code || error.name || 'navigation_failed').slice(0, 80) });
      await scoped(page, { timeoutMs: ROUTE_BUDGET_MS, signal: options.signal, allowed: options.allowed }, () => goto(page, CREATE_PATH));
      return { flow, fallback: true };
    }
  }
  async function continueBatch(page, options = {}) {
    return scoped(page, { timeoutMs: ROUTE_BUDGET_MS, ...options }, async () => {
      await guard(page);
      if (!/\/marketplace\/you\/selling\/?$/.test(new URL(page.url()).pathname)) {
        await goto(page, '/marketplace/you/selling');
      }
      await pause(page, 1500, 3000);
      const via = await createItem(page);
      emit(options, 'batch_create_reached', { via });
      return { flow: 'batch_from_selling', fallback: false };
    });
  }
  async function runStandaloneRoute(page, options = {}) {
    return scoped(page, { timeoutMs: ROUTE_BUDGET_MS, ...options }, async () => {
      const flow = chooseFlow();
      const started = clock(), targetMs = options.extended === true ? integer(45000, 180000) : null;
      const organicState = { likes: 0, shares: 0, friends: 0 };
      emit(options, 'standalone_route_start', { flow, light: options.light === true, extended: options.extended === true, targetMs });
      await guard(page);
      requireUnrestricted(page);
      if (options.light === true) {
        await goto(page, integer(0, 1) ? '/' : '/marketplace');
        await scrollPage(page, { count: 1 });
      } else {
        // browseFlow has no createItem call, including its flow 7 path.
        await browseFlow(page, flow, options);
        if([6,9].includes(flow))await goto(page,'/marketplace');
      }
      if (targetMs) {
        const until = Math.min(started + targetMs, (scopes.getStore()?.deadlineAt ?? Infinity) - 1000);
        while (clock() < until) {
          await guard(page);
          if (options.extended === true) await runOrganicEngagement(page, flow, organicState);
          await scrollPage(page, { count: 1 });
          const left = Math.floor(until - clock());
          if (left <= 0) break;
          const low = [6, 9].includes(flow) ? 8000 : 1500;
          const high = [6, 9].includes(flow) ? 15000 : 5500;
          const gap = cadence.range(low, high);
          if (left < gap.min) { await pause(page, left, left, false); break; }
          await pause(page, gap.min, Math.min(gap.max, left), false);
        }
      } else await pause(page, 1500, 3500);
      await guard(page);
      requireUnrestricted(page);
      emit(options, 'standalone_route_done', { flow, extended: options.extended === true, light: options.light === true, elapsedMs: clock() - started, targetMs, likes: organicState.likes, shares: organicState.shares, friends: organicState.friends });
      return { ok: true, flow, posted: false, elapsedMs: clock() - started, targetMs, likes: organicState.likes, shares: organicState.shares, friends: organicState.friends };
    });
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
    return scoped(page, options, async () => {
    const choice = integer(0, 2);
    emit(options, 'post_publish_navigation', { choice: ['A', 'B', 'C'][choice] });
    try {
      if (choice === 0) await pause(page, 8000, 15000);
      else {
        await goto(page, choice === 1 ? '/marketplace/you/selling' : '/');
        await scrollFor(page, 12000, choice === 1 ? 20000 : 18000);
      }
      emit(options, 'post_publish_navigation_done', { choice: ['A', 'B', 'C'][choice] });
      return { ok: true, choice: ['A', 'B', 'C'][choice] };
    } catch (error) {
      emit(options, 'navigation_warning', { reason: 'post_publish_tail_skipped' });
      return { ok: false, skipped: true, choice: ['A', 'B', 'C'][choice] };
    }
    });
  }
  return { waitRandom, scrollPage, typeText, chooseFlow, shuffleFields, fillFields, prePublish, postPublish, beforeRenewal, runStandaloneRoute, continueBatch };
}

module.exports = { formEvidence, FLOW_WEIGHTS, FIELDS, SEARCH_ITEMS, ROUTE_BUDGET_MS, createNavigationFlow, ...createNavigationFlow() };
