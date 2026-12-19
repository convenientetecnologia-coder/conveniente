'use strict';

const { setTimeout: sleep } = require('node:timers/promises');
const interactionBudget = require('./interactionBudget');
const interactionLease = require('./interactionLease');

const SELLING = '/marketplace/you/selling';
const SELLER_ORIGINS = new Set(['https://www.facebook.com', 'https://web.facebook.com', 'https://facebook.com']);
const SESSION_LIMIT_MS = 120_000;
const DAY_MS = 86_400_000;
const CARD_SELECTOR = '[aria-label*="Anunciado em "][aria-label*=" no classificado"]';
const calendar = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'America/Sao_Paulo', year: 'numeric', month: 'numeric', day: 'numeric'
});
const running = new WeakSet();

function parseListingLabel(label, now = Date.now()) {
  if (typeof label !== 'string') return null;
  const text = label.replace(/\s+/g, ' ').trim();
  const dates = [...text.matchAll(/(?:^|, )Anunciado em (\d{2})\/(\d{2})(?:\/(\d{4}))?(?=, |$)/gi)];
  const clicksText = text.match(/(?:^|, )(0|[1-9]\d*) cliques? no classificado$/i);
  if (dates.length !== 1 || !clicksText) return null;
  const clicks = Number(clicksText[1]);
  if (!Number.isSafeInteger(clicks)) return null;

  const [, dd, mm, yyyy] = dates[0];
  const day = Number(dd), month = Number(mm);
  const today = Object.fromEntries(calendar.formatToParts(now).map(({ type, value }) => [type, Number(value)]));
  const todayAt = Date.UTC(today.year, today.month - 1, today.day);
  const years = yyyy ? [Number(yyyy)] : [today.year, today.year - 1];
  for (const year of years) {
    if (year < 2000 || year > today.year) continue;
    const at = Date.UTC(year, month - 1, day);
    const date = new Date(at);
    if (at > todayAt || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) continue;
    return { clicks, date: date.toISOString().slice(0, 10), ageDays: (todayAt - at) / DAY_MS };
  }
  return null;
}

function sellingUrl(value) {
  try {
    const url = new URL(value);
    return SELLER_ORIGINS.has(url.origin) && !url.username && !url.password &&
      url.pathname.replace(/\/$/, '') === SELLING;
  } catch { return false; }
}

function sellerSurface(value) {
  try {
    const url = new URL(value);
    if (!SELLER_ORIGINS.has(url.origin)) return 'other_origin';
    const route = url.pathname.replace(/\/$/, '');
    if (route === '/marketplace/you/dashboard') return 'seller_dashboard';
    if (route.startsWith('/marketplace/profile')) return 'marketplace_profile';
    if (route.startsWith('/marketplace/create')) return 'composer';
    return 'other_page';
  } catch { return 'no_page'; }
}

// Every click is checked in the same document task that dispatches it. A
// delayed CDP evaluation must not make a change after the local deadline.
function inspectSelling({ action, origin, path, deadlineAt, cardSelector, candidate, receipt }) {
  if (Date.now() >= deadlineAt) return { stop: 'time_budget' };
  if (location.origin !== origin || location.pathname.replace(/\/$/, '') !== path) return { stop: 'left_selling' };

  const moreSelector = 'div[role="button"][aria-label^="Mais opções para "]';
  const confirmSelector = 'div[role="button"][aria-label="Excluir"]';
  const closeSelector = 'div[role="button"][aria-label="Fechar"]';
  const text = value => String(value || '').replace(/\s+/g, ' ').trim();
  const normalized = value => text(value).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const headings = 'h1,h2,h3,[role="heading"]';
  const label = element => element.getAttribute('aria-label');
  const visible = element => {
    if (!element?.isConnected || element.closest('[aria-hidden="true"],[inert]')) return false;
    const rect = element.getBoundingClientRect(), style = getComputedStyle(element);
    return rect.width > 1 && rect.height > 1 && style.display !== 'none' && style.visibility === 'visible' && Number(style.opacity) > 0;
  };
  const pointFor = element => {
    if (!visible(element) || element.disabled || element.closest('[aria-disabled="true"],[aria-busy="true"]')) return false;
    const rect = element.getBoundingClientRect();
    const left = Math.max(0, rect.left), right = Math.min(innerWidth, rect.right);
    const top = Math.max(0, rect.top), bottom = Math.min(innerHeight, rect.bottom);
    if (right - left < 2 || bottom - top < 2) return false;
    for (const [horizontal, vertical] of [[.5, .5], [.3, .5], [.7, .5], [.5, .3], [.5, .7]]) {
      const x = left + (right - left) * horizontal, y = top + (bottom - top) * vertical;
      const hit = document.elementFromPoint(x, y);
      if (hit && element.contains(hit) && Date.now() < deadlineAt) return { x, y };
    }
    return null;
  };
  const click = element => {
    if (!pointFor(element)) return false;
    element.click();
    return true;
  };
  const cards = [...document.querySelectorAll(cardSelector)];
  const menuItems = [...document.querySelectorAll('[role="menuitem"]')].filter(visible);
  const dialogs = [...document.querySelectorAll('[role="dialog"],[aria-modal="true"]')].filter(visible);
  const confirmHeadings = [...document.querySelectorAll(headings)].filter(element => visible(element) &&
    /^tem certeza de que voce quer excluir (?:esse|este|o) classificado\??$/.test(normalized(element.textContent)));
  const surveys = dialogs.filter(dialog => {
    const titles = [...dialog.querySelectorAll(headings)].filter(visible).map(el => normalized(el.textContent));
    return titles.includes('excluir classificado') && titles.includes('voce vendeu esse item?');
  });
  const matches = candidate ? cards.filter(card => label(card) === candidate.label) : [];

  if (action === 'scan') {
    if (dialogs.length || menuItems.length || confirmHeadings.length) return { stop: 'existing_overlay' };
    return { labels: cards.filter(visible).map(label) };
  }

  if (action === 'outcome') {
    const diagnostic = { matchingCards: matches.length, visibleCards: matches.filter(visible).length, loadedCards: cards.length,
      confirmationHeadings: confirmHeadings.length, dialogs: dialogs.length, surveys: surveys.length,
      headings: dialogs.flatMap(dialog => [...dialog.querySelectorAll(headings)].filter(visible).map(el => text(el.textContent).slice(0, 150))).slice(0, 8) };
    // A freshly opened post-deletion questionnaire is a separate success
    // screen. Some React versions retain the old card below this modal.
    if (surveys.length === 1 && dialogs.length === 1 && !confirmHeadings.length &&
      ![...surveys[0].querySelectorAll(confirmSelector)].some(visible)) {
      return { proof: matches.length ? 'survey_after_confirm' : 'removed_and_survey', survey: true };
    }
    if (matches.length || confirmHeadings.length) return { diagnostic };
    // The same listing can be re-rendered under a different metrics label.
    // A same-title card is intentionally treated as ambiguity.
    if (cards.some(card => text(label(card)).startsWith(candidate.title + ','))) return { diagnostic };
    const saleSurvey = surveys.length === 1 && dialogs.length === 1;
    const success = [...document.querySelectorAll('[role="status"],[role="alert"]')].some(element => visible(element) &&
      /^(?:seu |o )?classificado (?:foi )?excluido(?: com sucesso)?[.!]?$/.test(normalized(element.textContent)));
    if (saleSurvey || success) return { proof: saleSurvey ? 'removed_and_survey' : 'removed_and_notice', survey: saleSurvey };
    const remainingCards = cards.filter(visible);
    const loading = [...document.querySelectorAll('[aria-busy="true"],[role="progressbar"]')].some(visible);
    const neighborVisible = remainingCards.some(card => receipt.neighbors.includes(label(card)));
    // React may move the scroll anchor and refresh other cards' metrics after
    // removing a row. No scrolling or navigation is issued during this check.
    // Require a settled, painted seller list and continuous absence of this title.
    if (!dialogs.length && !loading && document.readyState === 'complete' && remainingCards.length) {
      return { proof: neighborVisible ? 'removed_from_list' : 'removed_from_refreshed_list' };
    }
    return { diagnostic };
  }

  if (action === 'dismiss') {
    if (!surveys.length) return { closed: true };
    if (surveys.length !== 1 || dialogs.length !== 1) return { stop: 'ambiguous_survey' };
    const buttons = [...surveys[0].querySelectorAll(closeSelector)].filter(visible);
    return { closed: buttons.length === 1 && click(buttons[0]) };
  }

  if (matches.length !== 1) return { stop: matches.length ? 'ambiguous_card' : 'card_changed' };
  const card = matches[0];
  let more;
  for (let root = card, depth = 0; root && root !== document.body && depth < 14; root = root.parentElement, depth++) {
    if (root !== card && (root.matches(cardSelector) || root.querySelectorAll(cardSelector).length !== 1)) break;
    const options = [...root.querySelectorAll(moreSelector)];
    if (options.length) {
      if (options.length === 1) more = options[0];
      break;
    }
  }
  if (!more) return { stop: 'card_menu_unbound' };
  const title = text(label(more).slice('Mais opções para '.length));
  if (!title || !text(label(card)).startsWith(title + ',') || candidate.title && candidate.title !== title) {
    return { stop: 'card_title_mismatch' };
  }

  if (action === 'scroll') {
    if (dialogs.length || menuItems.length || confirmHeadings.length) return { stop: 'existing_overlay' };
    if (!visible(card)) return { stop: 'card_not_visible' };
    if (cards.filter(other => text(label(other)).startsWith(title + ',')).length !== 1) return { stop: 'ambiguous_listing_title' };
    (visible(more) ? more : card).scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
    return { title };
  }
  if (action === 'hover') return { hoverPoint: pointFor(card) };
  if (action === 'more') {
    if (dialogs.length || menuItems.length || confirmHeadings.length || more.getAttribute('aria-expanded') === 'true') {
      return { stop: 'existing_overlay' };
    }
    if (!visible(more)) {
      const rect = more.getBoundingClientRect(), style = getComputedStyle(more);
      return { detail: 'card_menu_hidden', diagnostic: { width: rect.width, height: rect.height,
        visibility: style.visibility, display: style.display, opacity: style.opacity,
        hiddenAncestor: !!more.closest('[aria-hidden="true"],[inert]') } };
    }
    if (more.closest('[aria-disabled="true"],[aria-busy="true"]')) return { detail: 'card_menu_disabled' };
    return { point: pointFor(more), detail: 'card_menu_covered_or_offscreen' };
  }
  if (action === 'menu_delete') {
    if (confirmHeadings.length) return { stop: 'unexpected_confirmation' };
    if (more.getAttribute('aria-expanded') === 'false') return { detail: 'card_menu_not_expanded' };
    const matches = menuItems.filter(item => normalized(label(item)) === 'excluir classificado' || normalized(item.innerText) === 'excluir classificado');
    if (matches.length > 1) return { stop: 'ambiguous_delete_action' };
    if (matches.length !== 1) return { detail: 'delete_menuitem_missing' };
    return { point: pointFor(matches[0]), detail: 'delete_menuitem_not_clickable' };
  }
  if (action === 'confirm') {
    // The question and its heading vary across Marketplace versions. Bind the
    // newly opened confirmation to the exact listing title and Excluir control.
    const scoped = dialogs.filter(dialog => !dialog.contains(card) &&
      [...dialog.querySelectorAll(confirmSelector)].some(visible));
    const roots = scoped.filter(root => !scoped.some(other => other !== root && root.contains(other)));
    if (roots.length > 1) return { stop: 'ambiguous_confirmation' };
    if (!roots.length && confirmHeadings.length === 1) {
      for (let root = confirmHeadings[0].parentElement, depth = 0;
        root && root !== document.body && !root.contains(card) && depth < 14; root = root.parentElement, depth++) {
        if ([...root.querySelectorAll(confirmSelector)].some(visible)) { roots.push(root); break; }
      }
    }
    if (roots.length === 1) {
      let root = roots[0];
      // A heading-only ancestor may precede its sibling title. Widen within
      // the same confirmation, never into the original listing container.
      for (let depth = 0; root && root !== document.body && !root.contains(card) && depth < 14; root = root.parentElement, depth++) {
        const buttons = [...root.querySelectorAll(confirmSelector)].filter(visible);
        if (buttons.length > 1) return { stop: 'ambiguous_confirm_control' };
        const ownTitle = [...root.querySelectorAll('span,div,p,h2,h3,a,[aria-label]')].some(el => visible(el) &&
          (text(el.textContent) === title || text(label(el)) === title));
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), visibleText = [];
        while (walker.nextNode()) {
          const node = walker.currentNode;
          if (visible(node.parentElement) && text(node.textContent)) visibleText.push(text(node.textContent));
        }
        const plainConfirmation = /^(?:excluir classificado )?tem certeza de que voce quer excluir (?:esse|este|o) classificado\?? (?:excluir cancelar|cancelar excluir)$/.test(normalized(visibleText.join(' ')));
        if (buttons.length === 1 && (ownTitle || plainConfirmation)) {
          const index = cards.indexOf(card);
          const neighbors = cards.slice(Math.max(0, index - 2), index + 3).filter(other => other !== card).map(label);
          const scrollY = window.scrollY;
          return { point: pointFor(buttons[0]), neighbors, scrollY, detail: 'confirmation_button_not_clickable' };
        }
        if (root.matches('[role="dialog"],[aria-modal="true"]')) return { stop: 'confirmation_title_mismatch', diagnostic: {
          selectedTitle: title, dialogText: text(root.innerText).slice(0, 850)
        } };
      }
    }
    return { detail: 'scoped_confirmation_control_missing', diagnostic: {
      headings: [...document.querySelectorAll(headings)].filter(visible).slice(0, 8).map(el => text(el.textContent).slice(0, 150)),
      dialogCount: dialogs.length, menuCount: menuItems.length,
      deleteButtons: [...document.querySelectorAll(confirmSelector)].filter(visible).length
    } };
  }
  return { stop: 'invalid_action' };
}

async function pruneZeroClicks(page, {
  confirmed = false, onEvent = () => {}, random = Math.random, clock = Date.now, wait = sleep, signal
} = {}) {
  const skipped = reason => ({ skipped: true, deleted: 0, reason });
  if (confirmed !== true) return skipped('publication_unconfirmed');
  const url = page?.isClosed?.() ? '' : page?.url?.();
  if (!sellingUrl(url)) return { ...skipped('not_on_selling'), surface: sellerSurface(url) };
  if (running.has(page) || signal?.aborted) return skipped('busy_or_canceled');
  if (random() >= 0.6) return skipped('not_selected');

  const startedAt = clock();
  const initialBudget = interactionBudget.timeout(page, SESSION_LIMIT_MS, startedAt);
  if (initialBudget <= 0) return skipped('lease_budget');
  const deadlineAt = startedAt + initialBudget;
  const origin = new URL(url).origin;
  const draw = (min, max) => min + Math.floor(random() * (max - min + 1));
  const target = draw(2, 6);
  let deleted = 0, reason = 'time_budget', detail = null, diagnostic = null, current = null, issued = false;
  let lastUnavailable = null;
  const unavailable = new Set();
  const emit = (step, data) => { try { onEvent({ step, target, deleted, ...data }); } catch {} };
  const remaining = () => Math.min(deadlineAt - clock(), interactionBudget.timeout(page, SESSION_LIMIT_MS, clock()));
  const stop = (code, detail) => Object.assign(new Error(code), { pruneReason: code, detail });
  const assertReady = () => {
    if (signal?.aborted || page.isClosed?.()) throw stop('page_closed_or_canceled');
    if (!sellingUrl(page.url()) || new URL(page.url()).origin !== origin) throw stop('left_selling');
    if (remaining() <= 0) throw stop('time_budget');
    interactionLease.assert(page);
  };
  async function delay(ms) {
    assertReady();
    await wait(Math.min(ms, remaining()));
    assertReady();
  }
  async function read(action, candidate, receipt) {
    assertReady();
    const left = remaining();
    let timer;
    try {
      if (action === 'confirm') issued = true;
      const readAndAct = async () => {
        const data = await page.evaluate(inspectSelling, {
          action, origin, path: SELLING, cardSelector: CARD_SELECTOR,
          deadlineAt: Math.min(deadlineAt, clock() + left), candidate, receipt
        });
        if (data.hoverPoint) {
          assertReady();
          await page.mouse.move(data.hoverPoint.x, data.hoverPoint.y);
          return { hovered: true };
        }
        if (data.point) {
          // The DOM inspection binds this pointer event to the same card and
          // its freshly opened confirmation. No other account action owns this tab.
          assertReady();
          await page.mouse.click(data.point.x, data.point.y);
          return { ...data, clicked: true };
        }
        return data;
      };
      const data = await Promise.race([
        readAndAct(), new Promise((_, reject) => { timer = setTimeout(() => reject(stop('time_budget')), left); })
      ]);
      if (action === 'confirm') issued = data.clicked === true;
      if (data.stop) {
        const error = stop(data.stop);
        error.diagnostic = data.diagnostic;
        throw error;
      }
      return data;
    } finally { clearTimeout(timer); }
  }
  async function until(action, candidate, receipt, success, timeoutMs, failure) {
    const untilAt = clock() + Math.min(timeoutMs, remaining());
    let last;
    while (clock() < untilAt) {
      last = await read(action, candidate, receipt);
      if (success(last)) return last;
      await delay(Math.min(200, Math.max(0, untilAt - clock())));
    }
    const error = stop(failure, last?.detail);
    error.diagnostic = last?.diagnostic;
    throw error;
  }

  running.add(page);
  emit('prune_zero_clicks_start', { budgetMs: initialBudget });
  try {
    while (deleted < target) {
      const { labels } = await read('scan');
      const next = labels.map(label => ({ label, data: parseListingLabel(label, clock()) }))
        .find(candidate => !unavailable.has(candidate.label) && candidate.data?.clicks === 0 && candidate.data.ageDays >= 2 &&
          labels.indexOf(candidate.label) === labels.lastIndexOf(candidate.label));
      if (!next) { reason = lastUnavailable || 'no_eligible_card'; break; }
      current = next;
      try {
        current = { ...next, ...(await read('scroll', next)) };
        await delay(draw(800, 2200));
        await read('hover', current);
        await delay(draw(800, 2200));
        await until('more', current, null, r => r.clicked, 10_000, 'card_menu_not_ready');
      } catch (error) {
        // This path has not opened a menu. A disabled or ambiguous card
        // cannot prevent other eligible cards from being inspected.
        if (!['card_menu_not_ready','card_not_visible','card_menu_unbound','ambiguous_card',
          'card_title_mismatch','ambiguous_listing_title','card_changed'].includes(error.pruneReason)) throw error;
        unavailable.add(next.label);
        lastUnavailable = error.pruneReason;
        detail = error.detail || null;
        emit('prune_zero_clicks_item_skipped', { title: current.title, date: current.data.date, reason: lastUnavailable, detail, diagnostic: error.diagnostic });
        continue;
      }
      await delay(draw(800, 2200));
      await until('menu_delete', current, null, r => r.clicked, 7000, 'delete_option_not_ready');
      await delay(draw(800, 2200));
      const fresh = parseListingLabel(current.label, clock());
      if (fresh?.clicks !== 0 || fresh.ageDays < 2 || fresh.date !== current.data.date) throw stop('eligibility_changed');
      // After any uncertain submit we end the session. No repeat click after
      // a timeout or a lost browser response.
      const receipt = await until('confirm', current, null, r => r.clicked, 30_000, 'confirm_not_ready');
      let observedProof, proofSince = 0;
      const result = await until('outcome', current, receipt, r => {
        if (r.proof && r.proof === observedProof) return clock() - proofSince >= 1500;
        observedProof = r.proof;
        proofSince = clock();
        return false;
      }, 10_000, 'deletion_unconfirmed');
      issued = false;
      deleted++;
      unavailable.add(current.label);
      emit('prune_zero_clicks_item_deleted', { title: current.title, date: current.data.date, clicks: 0, proof: result.proof });
      await delay(draw(800, 2200));
      await until('dismiss', current, receipt, r => r.closed, 3500, 'survey_close_unconfirmed');
      if (deleted === target) { reason = 'target_reached'; break; }
      await delay(draw(2500, 5000));
    }
  } catch (error) {
    reason = error.pruneReason || error.code || 'prune_error';
    detail = error.detail || null;
    diagnostic = error.diagnostic || null;
  } finally {
    running.delete(page);
    emit('prune_zero_clicks_done', {
      elapsedMs: clock() - startedAt, reason, detail, diagnostic, possibleUnconfirmedDeletion: issued,
      ...(current ? { title: current.title, date: current.data.date } : {})
    });
  }
  return { deleted, target, reason };
}

module.exports = { pruneZeroClicks, parseListingLabel };
