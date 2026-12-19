'use strict';
const { inferProfileCreatedAtMs } = require('./robeManualRelease');
const MIN_ACCOUNT_AGE_MS = 7 * 86400000;
function eligibility(manifest, account, now = Date.now()) {
  if (require('./robeRateLimit').until(manifest, now)) return { allowed: false, reason: 'robe_rate_limit_quarantine' };
  const registeredAt = inferProfileCreatedAtMs(manifest, account);
  if (!Number.isFinite(now) || !registeredAt || registeredAt > now) return { allowed: false, reason: 'account_registration_unknown' };
  const ageMs = now - registeredAt;
  return { allowed: ageMs >= MIN_ACCOUNT_AGE_MS, reason: ageMs >= MIN_ACCOUNT_AGE_MS ? 'eligible' : 'account_younger_than_7_days', registeredAt, ageMs };
}
async function accountEligibility(account, { manifest, now = Date.now(), readManifest = name => require('./manifestStore').read(name) } = {}) {
  try { return eligibility(manifest || await readManifest(account), account, now); }
  catch { return { allowed: false, reason: 'account_registration_unavailable' }; }
}
module.exports = { MIN_ACCOUNT_AGE_MS, eligibility, accountEligibility };
