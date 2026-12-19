'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { settings } = require('./marketplacePostSettings');
const { parseListingLabel, sellingUrl, sellerSurface, createSellerSession, SESSION_LIMIT_MS } = require('./marketplaceSellerSession');
const DAY = 86_400_000;
const running = new Set();

function listingKey(title, date) {
  return `${date}|${String(title).normalize('NFC').replace(/\s+/g, ' ').trim().toLocaleLowerCase('pt-BR')}`;
}

function createHistoryStore(account, directory = path.join(__dirname, '..', 'dados', 'renew_history')) {
  if (typeof account !== 'string' || !/^[a-zA-Z0-9_-]{1,180}$/.test(account)) throw new Error('invalid_account');
  const file = path.join(directory, `renew_history_${account}.json`);
  return {
    async read() {
      try {
        const data = JSON.parse(await fs.readFile(file, 'utf8'));
        if (data.version !== 1 || !data.entries || Array.isArray(data.entries) || typeof data.entries !== 'object') throw new Error('invalid_history');
        return data.entries;
      } catch (error) {
        if (error.code === 'ENOENT') return {};
        throw error;
      }
    },
    async write(entries) {
      await fs.mkdir(directory, { recursive: true });
      const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
      try {
        await fs.writeFile(temporary, JSON.stringify({ version: 1, entries }), { flag: 'wx' });
        await fs.rename(temporary, file);
      } finally { await fs.rm(temporary, { force: true }).catch(() => {}); }
    }
  };
}

function trimHistory(entries, now) {
  const clean = {};
  for (const [key, entry] of Object.entries(entries)) {
    if (!entry || !Number.isFinite(entry.firstSeenAt) || !Number.isSafeInteger(entry.renewCount) || entry.renewCount < 0 ||
        !Number.isFinite(entry.nextEligibleAt) || !Number.isFinite(entry.lastRenewedAt)) throw new Error('invalid_history_entry');
    const lastSeen = Math.max(entry.firstSeenAt, entry.lastRenewedAt, Number(entry.lastSeenAt) || 0);
    if (lastSeen >= now - 50 * DAY) clean[key] = { ...entry };
  }
  return clean;
}

async function renewEngaged(page, {
  account, confirmed = false, config, deadlineAt: sharedDeadline = Infinity,
  clock = Date.now, random = Math.random, wait, signal, onEvent = () => {}, historyStore, accountManifest
} = {}) {
  const skip = reason => ({ skipped: true, renewed: 0, reason });
  const options = settings('renewEngaged', config);
  if (!options.enabled) return skip('disabled');
  if (!confirmed) return skip('publication_unconfirmed');
  const eligibilityCheck = await require('./marketplacePostSafety').accountEligibility(account, { manifest: accountManifest, now: clock() });
  if (!eligibilityCheck.allowed) return skip(eligibilityCheck.reason);
  if (!sellingUrl(page?.isClosed?.() ? '' : page?.url?.())) return { ...skip('not_on_selling'), surface: sellerSurface(page?.url?.()) };
  if (signal?.aborted || running.has(account)) return skip('busy_or_canceled');
  if (random() * 100 >= options.chancePercent) return skip('not_selected');
  const startedAt = clock(), deadlineAt = Math.min(sharedDeadline, startedAt + SESSION_LIMIT_MS);
  if (deadlineAt <= startedAt) return skip('time_budget');
  const session = createSellerSession(page, { clock, wait, signal, deadlineAt, account });
  if (session.remaining() < 40000) return skip('insufficient_item_budget');
  const { read, delay, until, escape, bounded, guard, fail } = session;
  const draw = (min, max) => min + Math.floor(random() * (max - min + 1));
  const target = draw(options.minItems, options.maxItems);
  let renewed = 0, reason = 'time_budget', entries, current, key, submitted = false, store, diagnostic = null, stage = 'history';
  let unchanged = 0, previousLabels = '', lastUnavailable;
  const unavailable = new Set();
  const emit = (step, data = {}) => { try { onEvent({ step, target, renewed, ...data }); } catch {} };
  const save = () => bounded(() => store.write(entries));
  const openMenu = async candidate => {
    stage = 'card_scroll';
    await read('scroll', candidate);
    await delay(draw(900, 2200));
    await read('hover', candidate);
    await delay(draw(900, 2200));
    stage = 'card_menu';
    await until('more', candidate, result => result.clicked, 10_000, 'card_menu_not_ready');
    await delay(draw(900, 2200));
    stage = 'renew_option';
    return until('renew_option', candidate, result => result.enabled || result.disabled, 20_000, 'renew_option_not_ready');
  };
  running.add(account);
  emit('renew_engaged_start', { budgetMs: Math.min(deadlineAt - startedAt, session.remaining()) });
  try {
    store = historyStore || createHistoryStore(account);
    entries = trimHistory(await bounded(() => store.read()), clock());
    await save();
    while (renewed < target) {
      if (session.remaining() < 40000) { reason = 'insufficient_item_budget'; break; }
      const { labels } = await read('scan');
      const candidates = labels.map(label => ({ label, data: parseListingLabel(label, clock()) }))
        .filter(item => item.data?.clicks >= 1 && !unavailable.has(item.label) &&
          labels.indexOf(item.label) === labels.lastIndexOf(item.label));
      let next;
      for (const candidate of candidates) {
        // The exact title is bound to the card's own action button before use.
        const info = await read('scroll', candidate).catch(error => {
          if (['ambiguous_listing_title', 'card_menu_unbound', 'card_title_mismatch', 'card_changed', 'card_not_visible'].includes(error.reason)) {
            unavailable.add(candidate.label); return null;
          }
          throw error;
        });
        if (!info) continue;
        const candidateKey = listingKey(info.title, candidate.data.date);
        const entry = entries[candidateKey] || { firstSeenAt: clock(), lastRenewedAt: 0, renewCount: 0, nextEligibleAt: 0 };
        entries[candidateKey] = { ...entry, lastSeenAt: clock() };
        next = { ...candidate, title: info.title, key: candidateKey }; break;
      }
      if (!next) {
        await save();
        const signature = labels.join('\n');
        unchanged = signature === previousLabels ? unchanged + 1 : 0;
        previousLabels = signature;
        if (unchanged >= 2 || !(await read('browse')).scrolled) { reason = lastUnavailable || 'no_eligible_card'; break; }
        await delay(draw(900, 2200));
        continue;
      }
      current = next; key = next.key;
      let menu;
      try { menu = await openMenu(current); }
      catch (error) {
        if (error.reason !== 'card_menu_not_ready') throw error;
        unavailable.add(current.label); lastUnavailable = error.reason;
        emit('renew_engaged_item_skipped', { title: current.title, date: current.data.date, reason: error.reason });
        continue;
      }
      if (menu.disabled) {
        if (menu.daysRemaining) entries[key].nextEligibleAt = clock() + menu.daysRemaining * DAY;
        await save();
        await escape();
        unavailable.add(current.label);
        emit('renew_engaged_item_deferred', { title: current.title, date: current.data.date, daysRemaining: menu.daysRemaining, nextEligibleAt: entries[key].nextEligibleAt });
        continue;
      }
      // Keep the attempt on disk before the pointer event. These timestamps
      // are advisory; future sessions always consult Facebook's live menu.
      const before = await read('renew_outcome', current);
      const fresh = before.labels.length === 1 ? parseListingLabel(before.labels[0], clock()) : null;
      if (!fresh || fresh.clicks < 1 || fresh.date !== current.data.date) throw fail('eligibility_changed');
      if (session.remaining() < 45000) throw fail('insufficient_confirmation_budget');
      entries[key].nextEligibleAt = clock() + 7 * DAY;
      entries[key].pendingAttemptAt = clock();
      await save(); guard();
      submitted = true; stage = 'renew_submit';
      const click = await read('renew_submit', current);
      if (!click.clicked) throw fail('renew_submit_unconfirmed');
      await delay(draw(900, 2200));
      let proof; stage = 'renew_outcome';
      const outcome = await read('renew_outcome', current);
      if (outcome.proof && !before.proof) proof = outcome.proof;
      const updated = outcome.labels.length === 1 ? parseListingLabel(outcome.labels[0], clock()) : null;
      if (!proof && updated?.ageDays === 0 && updated.clicks >= 1 && updated.date !== current.data.date) proof = 'listing_date_updated';
      if (!proof && !outcome.menuOpen && !outcome.overlay && outcome.labels.length === 1 && outcome.labels[0] === current.label) {
        const state = await openMenu(current);
        if (state.disabled && state.daysRemaining) proof = 'renew_menu_cooldown';
        await escape();
      }
      if (!proof) throw fail('renewal_unconfirmed');
      const now = clock();
      entries[key] = { ...entries[key], lastRenewedAt: now, renewCount: entries[key].renewCount + 1,
        nextEligibleAt: now + 7 * DAY, lastSeenAt: now };
      delete entries[key].pendingAttemptAt;
      await save();
      submitted = false; renewed++; unavailable.add(current.label);
      emit('renew_engaged_item_ok', { title: current.title, date: current.data.date, clicks: current.data.clicks, proof,
        renewCount: entries[key].renewCount, nextEligibleAt: entries[key].nextEligibleAt });
      if (renewed === target) { reason = 'target_reached'; break; }
      await delay(draw(2500, 5000));
    }
  } catch (error) {
    reason = error.reason || error.code || 'renew_error';
    diagnostic = error.diagnostic || { name: String(error.name || 'Error'), message: String(error.message || '').slice(0, 240) };
  } finally {
    running.delete(account);
    emit('renew_engaged_done', { elapsedMs: clock() - startedAt, reason, stage, diagnostic,
      title: current?.title, date: current?.data?.date, possibleUnconfirmedRenewal: submitted });
  }
  return { renewed, target, reason };
}

module.exports = { renewEngaged, listingKey, trimHistory, createHistoryStore };
