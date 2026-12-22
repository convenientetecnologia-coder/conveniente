'use strict';

// Only the explicit operator command creates this marker. A detector's
// humanHold/humanControl alone never exempts a blocked account from closure.
function requested(want) {
  return want?.manualHuman?.source === 'operator' &&
    typeof want.manualHuman.token === 'string' && want.manualHuman.token.length > 0;
}
function request(want, token, at = Date.now()) {
  return {...want, active:true, virtus:'off', humanHold:true,
    manualHuman:{source:'operator',token,at}};
}
function preserveOnOpen(want, networkPurpose) {
  return networkPurpose === 'human' || requested(want);
}
function release(want, token) {
  if (token && want?.manualHuman?.token !== token) return want;
  return {...want, manualHuman:null, humanHold:false};
}
function needsCadastro(manifest) {
  return Number(manifest?.stockAccountId)>0 && !manifest?.configuredAt;
}
function resume(want, {cadastro=false}={}) {
  const next = {...release(want), active:!cadastro, virtus:'off', provisioningPending:cadastro,
    provisioningAttempts:0, provisioningDeferrals:0, provisioningNextAt:0};
  if (next.provisioningResult) next.provisioningPreviousResult = next.provisioningResult;
  delete next.provisioningResult;
  return next;
}
function resetProblems(manifest, at = Date.now()) {
  const man = {...manifest};
  // Keep credentials, cookies, fingerprint, identity and browser directory.
  // The old verdict remains evidence, never a fresh authenticated proof.
  man.manualHumanReview = {at, previousFlags:man.accountFlags || {}, previousLoginFlow:man.loginFlow || null};
  man.accountFlags = {};
  delete man.loginFlow;
  delete man.accountSecurity;
  return man;
}
module.exports = {requested,request,release,resume,resetProblems,needsCadastro,preserveOnOpen};
