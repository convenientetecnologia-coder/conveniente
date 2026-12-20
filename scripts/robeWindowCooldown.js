'use strict';
const policy = require('./robeBatchPolicy');
function dueOutsideWindow(manifest, config, now) {
  return !!manifest && !policy.windowOpen(config, now) &&
    !(Number(manifest.robeCooldownUntil) > now) && !(Number(manifest.robeCooldownRemainingMs) > 0) &&
    !require('./robeRateLimit').until(manifest, now) &&
    !(require('./marketplaceIdentityState').holdUntil(manifest, now) > now) &&
    !require('./accountSecurityGate').fromFlags(manifest.accountFlags || {});
}
async function reschedule(account, { config = {}, store = require('./manifestStore'), clock = Date.now, random = Math.random } = {}) {
  if (policy.windowOpen(config, clock())) return { changed: false };
  if (!dueOutsideWindow(await store.read(account), config, clock())) return { changed: false };
  let until = 0, rolledAt = 0;
  const saved = await store.update(account, manifest => {
    // Recheck under the account lock: concurrent ticks must not roll twice.
    const now = clock();
    if (!dueOutsideWindow(manifest, config, now)) return manifest;
    const min = Math.max(1, Number(config.cooldownMinMinutes) || 60);
    const max = Math.max(min, Number(config.cooldownMaxMinutes) || 120);
    rolledAt = now;
    until = now + (min + Math.floor(random() * (max - min + 1))) * 60000;
    manifest.robeCooldownUntil = until;
    manifest.robeCooldownRemainingMs = 0;
    delete manifest.robeAwaitingEnqueue;
    delete manifest.robeAwaitingEnqueueAt;
    delete manifest.robeAwaitingEnqueueReason;
    return manifest;
  });
  if (!until) return { changed: false };
  if (saved?.robeCooldownUntil !== until) throw Error('outside_window_cooldown_persistence_unconfirmed');
  return { changed: true, until, rolledAt, delayMs: until - rolledAt };
}
module.exports = { dueOutsideWindow, reschedule };
