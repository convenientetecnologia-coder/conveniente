'use strict';

const { setTimeout: sleep } = require('node:timers/promises');
const interactionBudget = require('./interactionBudget');
const interactionLease = require('./interactionLease');
const { settings } = require('./marketplacePostSettings');
const { createPublishedHistoryStore, pruneEligibility } = require('./publishedHistory');
const { parseListingLabel, sellingUrl, sellerSurface, inspectSelling, SESSION_LIMIT_MS, SELLING, CARD_SELECTOR } = require('./marketplaceSellerSession');
const running = new WeakSet();
const cadence = require('./uiCadence');

async function pruneZeroClicks(page, {
  account, confirmed = false, onEvent = () => {}, random = Math.random, clock = Date.now, wait = sleep, signal, config,
  publishedHistoryStore, accountManifest, deadlineAt: sharedDeadline = Infinity
} = {}) {
  const skipped = reason => ({ skipped: true, deleted: 0, reason });
  const options = settings('pruneZeroClicks', config);
  if (!options.enabled) return skipped('disabled');
  if (confirmed !== true) return skipped('publication_unconfirmed');
  const eligibilityCheck = await require('./marketplacePostSafety').accountEligibility(account, { manifest: accountManifest, now: clock() });
  if (!eligibilityCheck.allowed) return skipped(eligibilityCheck.reason);
  const url = page?.isClosed?.() ? '' : page?.url?.();
  if (!sellingUrl(url)) return { ...skipped('not_on_selling'), surface: sellerSurface(url) };
  if (running.has(page) || signal?.aborted) return skipped('busy_or_canceled');
  if (random() * 100 >= options.chancePercent) return skipped('not_selected');

  const startedAt = clock();
  const initialBudget = Math.min(SESSION_LIMIT_MS, sharedDeadline - startedAt, interactionBudget.timeout(page, SESSION_LIMIT_MS, startedAt));
  if (initialBudget <= 0) return skipped('lease_budget');
  if (initialBudget < 45000) return skipped('insufficient_item_budget');
  const deadlineAt = startedAt + initialBudget;
  const origin = new URL(url).origin;
  const draw = (min, max) => min + Math.floor(random() * (max - min + 1));
  const target = draw(options.minItems, options.maxItems);
  let publicationHistory = [];
  const eligibility = (data, title) => pruneEligibility(data, title, publicationHistory, clock());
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
  async function delay(ms, poll = false) {
    assertReady();
    const duration = poll ? ms : cadence.range(ms).min;
    await cadence.wait(page, duration, { clock, sleep: wait, signal, guard: assertReady, deadlineAt });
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
      if (action === 'scan' && account) {
        try { await require('./robeListingHistory').observeLabels(account, data.labels, clock()); }
        catch (error) { emit('listing_click_history_error', { reason: String(error.code || error.message) }); }
        assertReady();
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
      await delay(Math.min(1600, Math.max(0, untilAt - clock())), true);
    }
    const error = stop(failure, last?.detail);
    error.diagnostic = last?.diagnostic;
    throw error;
  }

  running.add(page);
  try {
    let historyTimer;
    try {
      const store = publishedHistoryStore || createPublishedHistoryStore(account);
      publicationHistory = await Promise.race([store.read(clock()), new Promise((_, reject) => {
        historyTimer = setTimeout(() => reject(stop('time_budget')), remaining());
      })]);
      assertReady();
    } finally { clearTimeout(historyTimer); }
    emit('prune_zero_clicks_start', { budgetMs: initialBudget, minAgeHours: 18, legacyAfterHour: 12,
      timeZone: 'America/Sao_Paulo', publicationHistoryEntries: publicationHistory.length });
    while (deleted < target) {
      const { labels } = await read('scan');
      const next = labels.map(label => ({ label, data: parseListingLabel(label, clock()) }))
        .find(candidate => !unavailable.has(candidate.label) && candidate.data?.clicks === 0 && candidate.data.ageDays >= 1 &&
          labels.indexOf(candidate.label) === labels.lastIndexOf(candidate.label));
      if (!next) { reason = lastUnavailable || 'no_eligible_card'; break; }
      if (remaining() < 45000) { reason = 'insufficient_item_budget'; break; }
      current = next;
      try {
        await delay(250);
        current = { ...next, ...(await read('scroll', next)) };
        const decision = eligibility(current.data, current.title);
        if (!decision.eligible) {
          unavailable.add(current.label);
          emit('prune_zero_clicks_item_protected', { title: current.title, date: current.data.date, ...decision });
          continue;
        }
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
      if (!eligibility(fresh, current.title).eligible || fresh.date !== current.data.date) throw stop('eligibility_changed');
      if (remaining() < 32000) throw stop('insufficient_confirmation_budget');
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
      emit('prune_zero_clicks_item_deleted', { title: current.title, date: current.data.date, clicks: 0,
        eligibility: eligibility(fresh, current.title), proof: result.proof });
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
