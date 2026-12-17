'use strict';
// Shared by the server card and CT. Read-only projection for current and older workers.
const LoginDeviceReview = (() => {
  const label = 'Login: confirmação em outro aparelho';
  const errors = new Set(['other_device_approval_required', 'other_device_no_switch', 'other_device_no_app', 'other_device_no_continue']);

  // One-time pre-3c1bc17a correction from a matched drive_done and blocked event.
  // The key identifies a specific closed attempt. A new attempt has different timestamps.
  const archivedAttempts = new Set(['5258:1797462062114:1797462087810:1797462087815']);
  function applies(p) {
    if (!p || p.trabalhando || p.provisioningPending || p.passwordChangeRequired || p.banned ||
        p.captchaCheckpoint || p.marketplaceDisabled || p.whatsappConfirm || p.accountCodePhone ||
        p.accountCodeWhatsapp || p.accountCodeEmail || p.identityRequired || p.identitySubmitted || p.idVirtus ||
        p.twoFactor || p.appealSubmitted) return false;
    const result = p.provisioningResult, flow = p.loginFlow;
    if (flow?.stage === 'verified' || (p.loginStatus && !['incomplete','other_device'].includes(p.loginStatus.key))) return false;
    if (p.loginStatus?.key === 'other_device') return true;
    if (result?.state !== 'blocked' || Number(flow?.at || 0) > Number(result.at || 0)) return false;
    if (result.reason === 'device_confirmation' && errors.has(result.error)) return true;
    if (result.reason !== 'login_required' || result.error !== 'still_login_required:auth_platform' ||
        flow?.stage !== 'incomplete' || flow.error !== result.error) return false;
    return archivedAttempts.has([p.stockAccountId,flow.submittedAt,flow.at,result.at].join(':'));
  }
  return { label, applies };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = LoginDeviceReview;
