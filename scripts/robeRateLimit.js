'use strict';
const MIN_PAUSE_MS = 60 * 60 * 1000;
const MAX_PAUSE_MS = 120 * 60 * 1000;
const PAUSE_MS = MIN_PAUSE_MS; // compatibility: callers needing a floor
function duration(random = Math.random) { return MIN_PAUSE_MS + Math.floor(Math.max(0, Math.min(1 - Number.EPSILON, Number(random()) || 0)) * (MAX_PAUSE_MS - MIN_PAUSE_MS + 1)); }
function until(manifest, now = Date.now()) {
  const value = Number(manifest?.robeRateLimitedUntil);
  return Number.isFinite(value) && value > now ? value : 0;
}
function temporaryBlockText(value) {
  const text = String(value || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  return /\bvoce esta (?:temporariamente bloquead[oa]|bloquead[oa] temporariamente)\b|\byou(?:(?:'|’)re| are) temporarily blocked\b/.test(text);
}
function apply(manifest, { now = Date.now(), source = 'rate_limited', random = Math.random, durationMs } = {}) {
  if (!Number.isFinite(now) || now <= 0) throw Error('invalid_rate_limit_time');
  const requested = durationMs ?? duration(random);
  if (!Number.isFinite(requested) || requested < MIN_PAUSE_MS || requested > MAX_PAUSE_MS) throw Error('invalid_rate_limit_duration');
  // Re-reading the same modal during quarantine must not create a sliding ban.
  const next = manifest.accountRateLimitPolicyVersion === 2 && until(manifest, now) || now + requested;
  manifest.accountRateLimitPolicyVersion = 2;
  const previous = Number(manifest.robeCooldownUntil) || 0;
  manifest.robeRateLimitedAt = now;
  manifest.robeRateLimitedUntil = next;
  manifest.robeRateLimitedSource = String(source).slice(0, 100);
  manifest.robeCooldownUntil = Math.max(previous, next);
  if (previous <= next || manifest.robePauseReason === 'rate_limited') manifest.robePauseReason = 'rate_limited';
  return manifest;
}
async function pause(account, { now = Date.now(), source, random, durationMs, store = require('./manifestStore'), onEvent = () => {} } = {}) {
  let expiresAt;
  const saved = await store.update(account, manifest => {
    const updated = apply(manifest || {}, { now, source, random, durationMs });
    expiresAt = updated.robeRateLimitedUntil;
    return updated;
  });
  if (!expiresAt || saved?.robeRateLimitedUntil !== expiresAt) {
    throw Error('rate_limit_quarantine_persistence_unconfirmed');
  }
  const event = { step: 'robe_rate_limit_quarantine', reason: 'rate_limited', until: expiresAt, durationMs: expiresAt - now, source };
  try { onEvent(event); } catch {}
  return event;
}
module.exports = { PAUSE_MS, MIN_PAUSE_MS, MAX_PAUSE_MS, duration, until, temporaryBlockText, apply, pause };
