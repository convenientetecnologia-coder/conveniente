'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const HOUR_MS = 3600000;
const RETENTION_MS = 48 * HOUR_MS;
const locks = new Map();
let sequence = 0;
const localHour = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Sao_Paulo', hour: '2-digit', hourCycle: 'h23' });

function normalizeTitle(value) {
  return String(value || '').normalize('NFC').replace(/\s+/gu, ' ').trim().toLocaleLowerCase('pt-BR');
}

function compact(entries, now) {
  if (!Array.isArray(entries)) throw new Error('invalid_publication_history');
  const latest = new Map();
  for (const entry of entries) {
    if (!entry || typeof entry.title !== 'string' || !normalizeTitle(entry.title) ||
        !Number.isSafeInteger(entry.publishedAt) || entry.publishedAt <= 0 || entry.publishedAt > now) {
      throw new Error('invalid_publication_history_entry');
    }
    if (now - entry.publishedAt > RETENTION_MS) continue;
    const title = normalizeTitle(entry.title);
    if (!latest.has(title) || latest.get(title).publishedAt < entry.publishedAt) latest.set(title, { title, publishedAt: entry.publishedAt });
  }
  return [...latest.values()].sort((a, b) => a.publishedAt - b.publishedAt);
}

function withLock(file, operation) {
  const previous = locks.get(file) || Promise.resolve();
  const task = previous.catch(() => {}).then(operation);
  locks.set(file, task);
  return task.finally(() => { if (locks.get(file) === task) locks.delete(file); });
}

function createPublishedHistoryStore(account, directory = path.join(__dirname, '..', 'dados', 'published_history')) {
  if (typeof account !== 'string' || !/^[a-zA-Z0-9_-]{1,180}$/.test(account)) throw new Error('invalid_account');
  const file = path.join(directory, account, 'published_history.json');
  async function load() {
    try {
      const data = JSON.parse(await fs.readFile(file, 'utf8'));
      if (data.version !== 1 || !Array.isArray(data.entries)) throw new Error('invalid_publication_history');
      return data.entries;
    } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  }
  async function write(entries) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    const temporary = `${file}.${process.pid}.${++sequence}.tmp`;
    let handle;
    try {
      handle = await fs.open(temporary, 'wx');
      await handle.writeFile(JSON.stringify({ version: 1, entries }), 'utf8');
      await handle.sync();
      await handle.close(); handle = null;
      await fs.rename(temporary, file);
    } finally {
      await handle?.close().catch(() => {});
      await fs.rm(temporary, { force: true }).catch(() => {});
    }
  }
  return {
    read(now = Date.now()) {
      return withLock(file, async () => {
        const original = await load(), entries = compact(original, now);
        if (JSON.stringify(original) !== JSON.stringify(entries)) await write(entries);
        return entries;
      });
    },
    record(title, publishedAt, now = Date.now()) {
      return withLock(file, async () => {
        const entries = compact([...(await load()), { title: normalizeTitle(title), publishedAt }], now);
        await write(entries);
        return { title: normalizeTitle(title), publishedAt, retained: entries.length };
      });
    }
  };
}

function pruneEligibility(data, title, history, now = Date.now()) {
  if (!data || data.clicks !== 0) return { eligible: false, reason: 'has_clicks_or_unknown' };
  if (data.ageDays === 0) return { eligible: false, reason: 'published_today' };
  if (data.ageDays >= 2) return { eligible: true, reason: 'D2_or_older' };
  if (data.ageDays !== 1) return { eligible: false, reason: 'unknown_date' };
  const matches = history.filter(entry => normalizeTitle(entry.title) === normalizeTitle(title));
  if (matches.length) {
    // Repeated titles use the latest timestamp, preserving the youngest
    // listing when its DOM cannot distinguish two publications by time.
    const publishedAt = Math.max(...matches.map(entry => entry.publishedAt));
    const ageMs = now - publishedAt;
    return { eligible: ageMs >= 18 * HOUR_MS, reason: ageMs >= 18 * HOUR_MS ? 'D1_at_least_18h' : 'D1_under_18h', publishedAt, ageMs };
  }
  const afterNoon = Number(localHour.format(now)) >= 12;
  return { eligible: afterNoon, reason: afterNoon ? 'legacy_D1_after_noon' : 'legacy_before_noon' };
}

module.exports = { createPublishedHistoryStore, normalizeTitle, pruneEligibility, RETENTION_MS };
