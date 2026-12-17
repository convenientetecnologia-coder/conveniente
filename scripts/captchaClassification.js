'use strict';
// Reason codes from observed controls, never paths, URLs or generic checkpoints.
function isCaptcha(reason){
 const r=String(reason||'').toLowerCase().replace(/^(?:configure_blocked_|still_login_required:|account_security:)/,'');
 return /^(?:captcha_checkpoint|checkpoint_captcha|captcha_persona|recaptcha_enterprise|visible_recaptcha_challenge|captcha_after_cookie_continue_password|captcha_requires_human)(?:$|:|_failed$)/.test(r);
}
module.exports={isCaptcha};
