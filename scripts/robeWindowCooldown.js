'use strict';
const policy = require('./robeBatchPolicy');
function dueOutsideWindow(manifest, config, now) {
  return !!manifest && !policy.windowOpen(config, now) &&
    !(Number(manifest.robeCooldownUntil) > now) && !(Number(manifest.robeCooldownRemainingMs) > 0) &&
    !require('./robeRateLimit').until(manifest, now) &&
    !(require('./marketplaceIdentityState').holdUntil(manifest, now) > now) &&
    !require('./accountSecurityGate').fromFlags(manifest.accountFlags || {});
}
async function reschedule(account, { config = {}, store = require('./manifestStore'), clock = Date.now, random = Math.random, onEvent } = {}) {
  const result = await require('./robeRhythm').outside(account,config,{store,clock,random,...(onEvent?{onEvent}:{})});
  return { ...result, changed:result.changed===true, until:result.nextAt };
}
module.exports = { dueOutsideWindow, reschedule };
