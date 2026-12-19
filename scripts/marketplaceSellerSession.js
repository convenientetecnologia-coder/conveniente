'use strict';

const { setTimeout: sleep } = require('node:timers/promises');
const interactionBudget = require('./interactionBudget');
const interactionLease = require('./interactionLease');
const cadence = require('./uiCadence');

const SELLING = '/marketplace/you/selling';
const SELLER_ORIGINS = new Set(['https://www.facebook.com', 'https://web.facebook.com', 'https://facebook.com']);
const SESSION_LIMIT_MS = 600_000;
const DAY_MS = 86_400_000;
const CARD_SELECTOR = '[aria-label*="Anunciado em "][aria-label*=" no classificado"]';
const calendar = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'America/Sao_Paulo', year: 'numeric', month: 'numeric', day: 'numeric'
});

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
  const rateLimited = [...document.querySelectorAll('h1,h2,[role="heading"],[role="dialog"],[aria-modal="true"]')]
    .filter(el => visible(el) && !el.closest(cardSelector + ',article,[role="feed"],[role="grid"]'))
    .some(el => /voce esta (?:temporariamente bloqueado|bloqueado temporariamente)|you(?:'|’)re temporarily blocked|limite temporario|temporary limit|limitamos a frequencia|we limit how often/.test(normalized(el.innerText || el.textContent)));
  if (rateLimited) return { stop: 'rate_limited' };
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

  if (action === 'browse') {
    if (dialogs.length || menuItems.length) return { stop: 'existing_overlay' };
    const last = cards.filter(visible).at(-1);
    if (!last) return { end: true };
    last.scrollIntoView({ behavior: 'smooth', block: 'end' });
    for (let root = last.parentElement; root; root = root.parentElement) {
      if (root.scrollHeight > root.clientHeight + 10 && /auto|scroll/.test(getComputedStyle(root).overflowY)) {
        root.scrollBy({ top: 560, behavior: 'smooth' });
        return { scrolled: true };
      }
    }
    window.scrollBy({ top: 560, behavior: 'smooth' });
    return { scrolled: true };
  }

  if (action === 'renew_outcome') {
    const notice = [...document.querySelectorAll('[role="status"],[role="alert"]')].some(element => visible(element) &&
      /^(?:seu |o )?classificado (?:foi )?renovado(?: com sucesso)?[.!]?$/.test(normalized(element.textContent)));
    return { proof: notice ? 'renewed_notice' : null,
      labels: cards.filter(card => text(label(card)).startsWith(candidate.title + ',')).map(label),
      menuOpen: menuItems.length > 0, overlay: dialogs.length > 0 };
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
  if (action === 'renew_option' || action === 'renew_submit') {
    // Some Marketplace menus use a dialog as their outer portal. Only a
    // dialog containing the visible menu items may be treated as that menu.
    const blockingDialogs = dialogs.filter(dialog => !menuItems.some(item => dialog.contains(item)));
    if (blockingDialogs.length && !confirmHeadings.length && blockingDialogs.every(dialog => !text(dialog.innerText))) {
      return { detail: 'renew_menu_loading' };
    }
    if (blockingDialogs.length || confirmHeadings.length) return { stop: 'unexpected_confirmation', diagnostic: {
      dialogs: blockingDialogs.map(dialog => text(dialog.innerText).slice(0, 600)), menuCount: menuItems.length
    } };
    if (more.getAttribute('aria-expanded') === 'false') return { detail: 'card_menu_not_expanded' };
    const options = menuItems.filter(item => /^renovar(?: classificado|\s*\(\d+ dias?\))$/.test(normalized(label(item) || item.innerText)));
    if (options.length > 1) return { stop: 'ambiguous_renew_action' };
    if (!options.length) return { detail: 'renew_menuitem_missing' };
    const option = options[0], caption = text(label(option) || option.innerText);
    if (option.closest('[aria-disabled="true"]') || option.disabled) {
      const days = caption.match(/\((\d+) dias?\)/i);
      const daysRemaining = days ? Number(days[1]) : null;
      return { disabled: true, daysRemaining: Number.isSafeInteger(daysRemaining) && daysRemaining > 0 ? daysRemaining : null };
    }
    if (normalized(caption) !== 'renovar classificado') return { detail: 'unrecognized_renew_option' };
    return action === 'renew_option' ? { enabled: true } : { point: pointFor(option), detail: 'renew_not_clickable' };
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

function createSellerSession(page, { clock = Date.now, wait = sleep, signal, deadlineAt, account }) {
  const origin = new URL(page.url()).origin;
  const fail = reason => Object.assign(new Error(reason), { reason });
  const remaining = () => Math.min(deadlineAt - clock(), interactionBudget.timeout(page, SESSION_LIMIT_MS, clock()));
  const guard = () => {
    if (signal?.aborted || page.isClosed?.()) throw fail('page_closed_or_canceled');
    if (!sellingUrl(page.url()) || new URL(page.url()).origin !== origin) throw fail('left_selling');
    if (remaining() <= 0) throw fail('time_budget');
    interactionLease.assert(page);
  };
  async function bounded(operation) {
    guard();
    let timer;
    try {
      return await Promise.race([Promise.resolve().then(operation), new Promise((_, reject) => {
        timer = setTimeout(() => reject(fail('time_budget')), remaining());
      })]);
    } finally { clearTimeout(timer); }
  }
  async function delay(ms, poll = false) {
    const duration = poll ? ms : cadence.range(ms).min;
    await bounded(() => cadence.wait(page, duration, { clock, sleep: wait, signal, guard, deadlineAt }));
    guard();
  }
  async function read(action, candidate) {
    if (action === 'scroll' || action === 'browse') await delay(250);
    return bounded(async () => {
      const data = await page.evaluate(inspectSelling, {
        action, candidate, origin, path: SELLING, cardSelector: CARD_SELECTOR, deadlineAt
      });
      guard();
      if (data.stop) throw Object.assign(fail(data.stop), { diagnostic: data.diagnostic });
      if (action === 'scan' && account) {
        try { await require('./robeListingHistory').observeLabels(account, data.labels, clock()); }
        catch (error) { require('./stepLog').appendJSONL(account, 'robe', { step: 'listing_click_history_error', reason: String(error.code || error.message) }); }
        guard();
      }
      if (data.hoverPoint) await page.mouse.move(data.hoverPoint.x, data.hoverPoint.y);
      if (data.point) {
        guard();
        await page.mouse.click(data.point.x, data.point.y);
        return { ...data, clicked: true };
      }
      return data;
    });
  }
  async function until(action, candidate, accept, timeoutMs, reason) {
    const untilAt = clock() + Math.min(timeoutMs, remaining());
    while (clock() < untilAt) {
      const result = await read(action, candidate);
      if (accept(result)) return result;
      await delay(Math.min(1600, Math.max(0, untilAt - clock())), true);
    }
    throw fail(reason);
  }
  async function escape() {
    await delay(250);
    await bounded(() => page.keyboard.press('Escape'));
  }
  return { read, delay, until, escape, bounded, remaining, guard, fail };
}

module.exports = { parseListingLabel, sellingUrl, sellerSurface, inspectSelling, createSellerSession, SESSION_LIMIT_MS, SELLING, CARD_SELECTOR };
