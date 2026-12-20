'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const RETENTION_MS = 30 * 86_400_000;
const locks = new Map();
let seq = 0;
const key = value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const calendar = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' });
function dateKey(now) {
  const p = Object.fromEntries(calendar.formatToParts(now).map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}
function compact(entries, now) {
  if (!Array.isArray(entries)) throw Error('invalid_listing_history');
  return entries.filter(e => Number.isSafeInteger(e?.publishedAt) && e.publishedAt > 0 && e.publishedAt <= now && now - e.publishedAt <= RETENTION_MS &&
    typeof e.title === 'string' && key(e.title) && typeof e.city === 'string' && typeof e.location === 'string');
}
function store(account, directory = path.join(__dirname, '..', 'dados', 'robe_listing_history')) {
  if (!/^[a-zA-Z0-9_-]{1,180}$/.test(account)) throw Error('invalid_account');
  const file = path.join(directory, account + '.json');
  const load = async () => {
    try { const data = JSON.parse(await fs.readFile(file, 'utf8')); if (data.version !== 1) throw Error('invalid_listing_history_version'); return data.entries; }
    catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  };
  async function write(entries) {
    await fs.mkdir(directory, { recursive: true });
    const tmp = `${file}.${process.pid}.${++seq}.tmp`;
    try { await fs.writeFile(tmp, JSON.stringify({ version: 1, entries }), { flag: 'wx' }); await fs.rename(tmp, file); }
    finally { await fs.rm(tmp, { force: true }); }
  }
  const locked = operation => {
    const task = (locks.get(file) || Promise.resolve()).catch(() => {}).then(operation);
    locks.set(file, task);
    return task.finally(() => { if (locks.get(file) === task) locks.delete(file); });
  };
  return {
    read(now = Date.now()) { return locked(async () => { const old = await load(), rows = compact(old, now); if (rows.length !== old.length) await write(rows); return rows; }); },
    record(entry, now = Date.now()) { return locked(async () => {
      if (!entry || !key(entry.title) || !key(entry.city) || !key(entry.location) || !Number.isSafeInteger(entry.publishedAt) || entry.publishedAt > now || entry.publishedAt <= 0) throw Error('invalid_listing_publication');
      const rows = compact(await load(), now);
      const id = entry.listingId ? `id:${entry.listingId}` : `at:${entry.publishedAt}:${key(entry.title)}`;
      if (!rows.some(r => r.id === id)) rows.push({ ...entry, id, size: /^[PMG]$/i.test(entry.size) ? entry.size.toUpperCase() : null, clicks: null, clicksAt: null });
      await write(rows); return { retained: rows.length, id };
    }); },
    observe(cards, now = Date.now()) { return locked(async () => {
      const old = await load(), rows = compact(old, now); let updated = 0;
      for (const card of cards) {
        if (!Number.isSafeInteger(card.clicks) || card.clicks < 0 || !card.date || !card.title) continue;
        const matches = rows.filter(e => key(e.title) === key(card.title) && dateKey(e.publishedAt) === card.date);
        // A duplicated title/date is not evidence that both advertisements got clicks.
        if (matches.length !== 1) continue;
        const e = matches[0]; e.clicks = card.clicks; e.clicksAt = now;
        if (card.clicks >= 1) e.lastPositiveClickAt = now;
        updated++;
      }
      if (updated || rows.length !== old.length) await write(rows);
      return { updated, retained: rows.length };
    }); }
  };
}
function engagedLocations(entries, city, now = Date.now()) {
  return new Set(compact(entries, now).filter(e => {
    const at = e.lastPositiveClickAt ?? (e.clicks >= 1 ? e.clicksAt : null);
    return key(e.city) === key(city) && Number.isSafeInteger(at) && at <= now && now - at <= RETENTION_MS;
  }).map(e => key(e.location)));
}
function chooseLocation(candidates, city, entries, { random = Math.random, now = Date.now() } = {}) {
  if (!candidates.length) return null;
  const engaged = engagedLocations(entries, city, now);
  const good = candidates.filter(c => engaged.has(key(c))), explore = candidates.filter(c => !engaged.has(key(c)));
  const pool = good.length && explore.length ? (random() < .8 ? good : explore) : good.length ? good : explore;
  return pool[Math.min(pool.length - 1, Math.floor(random() * pool.length))];
}
function cardsFromLabels(labels, now = Date.now()) {
  const { parseListingLabel } = require('./marketplaceSellerSession');
  return labels.map(label => {
    const data = parseListingLabel(label, now), marker = String(label).match(/,\s*Anunciado em\s+\d{2}\/\d{2}/i);
    if (!data || !marker) return null;
    const prefix = label.slice(0, marker.index).replace(/\s+/g, ' ').trim();
    // Seller accessibility labels put price and availability between the title
    // and publication date. Preserve commas inside the title itself.
    const priced = prefix.match(/^(.*),\s*(?:R\$\s*\d[\d., ]*|Gr[aá]tis|Gratuito|A combinar)(?:,.*)?$/iu);
    const title = (priced ? priced[1] : prefix).trim();
    return title ? { ...data, title } : null;
  }).filter(Boolean);
}
async function observeLabels(account, labels, now = Date.now()) {
  if (!account || !labels?.length) return { updated: 0 };
  return store(account).observe(cardsFromLabels(labels, now), now);
}
async function refreshFromPage(page, account) {
  const { sellingUrl, CARD_SELECTOR } = require('./marketplaceSellerSession');
  if (!sellingUrl(page?.url?.())) return { skipped: true, reason: 'not_on_selling' };
  require('./interactionLease').assert(page);
  let timer;
  try {
    const labels = await Promise.race([page.evaluate(selector => {
      if (!/^\/marketplace\/you\/selling\/?$/.test(location.pathname)) return [];
      return [...document.querySelectorAll(selector)].filter(el => {
        const r = el.getBoundingClientRect(), s = getComputedStyle(el);
        return r.width > 0 && r.height > 0 && s.display !== 'none' && s.visibility !== 'hidden';
      }).map(el => el.getAttribute('aria-label'));
    }, CARD_SELECTOR), new Promise((_, reject) => { timer = setTimeout(() => reject(Error('listing_history_read_timeout')), 5000); })]);
    require('./interactionLease').assert(page);
    return observeLabels(account, labels);
  } finally { clearTimeout(timer); }
}
module.exports = { RETENTION_MS, key, dateKey, compact, store, chooseLocation, engagedLocations, cardsFromLabels, observeLabels, refreshFromPage };
