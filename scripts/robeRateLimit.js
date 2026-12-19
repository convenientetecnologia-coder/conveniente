'use strict';
const PAUSE_MS = 4 * 60 * 60 * 1000;
function until(manifest, now = Date.now()) {
  const value = Number(manifest?.robeRateLimitedUntil);
  return Number.isFinite(value) && value > now ? value : 0;
}
function temporaryBlockText(value) {
  const text = String(value || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  return /\bvoce esta (?:temporariamente bloqueado|bloqueado temporariamente)\b|\byou(?:'|’)re temporarily blocked\b/.test(text);
}
function apply(manifest, { now = Date.now(), source = 'rate_limited' } = {}) {
  if (!Number.isFinite(now) || now <= 0) throw Error('invalid_rate_limit_time');
  const next = Math.max(until(manifest, now), now + PAUSE_MS);
  const previous = Number(manifest.robeCooldownUntil) || 0;
  manifest.robeRateLimitedAt = now;
  manifest.robeRateLimitedUntil = next;
  manifest.robeRateLimitedSource = String(source).slice(0, 100);
  manifest.robeCooldownUntil = Math.max(previous, next);
  if (previous <= next || manifest.robePauseReason === 'rate_limited') manifest.robePauseReason = 'rate_limited';
  return manifest;
}
async function pause(account, { now = Date.now(), source, store = require('./manifestStore'), onEvent = () => {} } = {}) {
  let expiresAt;
  const saved = await store.update(account, manifest => {
    const updated = apply(manifest || {}, { now, source });
    expiresAt = updated.robeRateLimitedUntil;
    return updated;
  });
  if (!expiresAt || saved?.robeRateLimitedUntil !== expiresAt) {
    throw Error('rate_limit_quarantine_persistence_unconfirmed');
  }
  const event = { step: 'robe_rate_limit_quarantine', reason: 'rate_limited', until: expiresAt, durationMs: PAUSE_MS, source };
  try { onEvent(event); } catch {}
  return event;
}
module.exports = { PAUSE_MS, until, temporaryBlockText, apply, pause };
