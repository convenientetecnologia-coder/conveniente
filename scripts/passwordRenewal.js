'use strict';

const reason = 'password_change_required';
function required(error) {
  return /^(?:(?:account_security|still_login_required):|configure_blocked_)?password_(?:change|reset)_required$/.test(String(error || ''));
}
function clearLoginFailure(flags) {
  for (const key of Object.keys(flags)) {
    if (/^(?:loginRequired|lastLoginRequired|loginReason|loginSource|loginRemediateFailed)/.test(key)) delete flags[key];
  }
}
function mark(manifest, now = Date.now()) {
  const man = { ...manifest, accountFlags: { ...manifest?.accountFlags } };
  clearLoginFailure(man.accountFlags);
  man.accountFlags.passwordChangeRequired = true;
  man.accountFlags.passwordChangeRequiredAt = now;
  man.accountSecurity = { state: 'password', reason, at: now };
  man.loginFlow = { version: 1, stage: 'awaiting_new_password', at: now };
  return man;
}
function cookieKey(cookies) {
  return JSON.stringify((cookies || []).map(cookie => Object.fromEntries(Object.entries(cookie).sort(([a], [b]) => a.localeCompare(b))))
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))));
}
// Compare actual saved data: a repeated delivery or a label edit is not a new login.
function changes(before, after) {
  return {
    password: !!after.password && after.password !== before?.password,
    cookies: cookieKey(after.cookies) !== cookieKey(before?.cookies)
  };
}
function prepareUpdate(before, after, now = Date.now()) {
  const changed = changes(before, after);
  if (!changed.password && !changed.cookies) return after;
  const man = { ...after, accountFlags: { ...after.accountFlags } };
  clearLoginFailure(man.accountFlags);
  delete man.accountFlags.passwordChangeRequired;
  delete man.accountFlags.passwordChangeRequiredAt;
  if (man.accountSecurity?.state === 'password') man.accountSecurity = null;
  man.loginFlow = { version: 1, stage: 'queued', at: now };
  man.accountFlags.loginAttemptCount = 0;
  if (changed.cookies) man.sessionRejected = false;
  man.stockAuthUpdate = { id: require('crypto').randomUUID(), at: now, pending: true, passwordChanged: changed.password, cookiesChanged: changed.cookies };
  return man;
}
function queue(want, update) {
  if (want?.stockAuthUpdateId === update.id) return want;
  const next = { ...want, active: false, virtus: 'off', provisioningPending: true,
    provisioningAttempts: 0, provisioningDeferrals: 0, provisioningNextAt: 0, stockAuthUpdateId: update.id };
  for (const key of ['provisioningResult', 'provisioningWaitReason', 'provisioningLastError']) delete next[key];
  return next;
}
module.exports = { reason, required, mark, changes, prepareUpdate, queue };
