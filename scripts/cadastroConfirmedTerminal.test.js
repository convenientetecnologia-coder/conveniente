'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{captchaResult}=require('./cadastroConfirmedTerminal');
test('only the explicit concluded captcha verdict is recovered, never a URL or technical error',()=>{
 const w=error=>({provisioningResult:{state:'blocked',reason:'captcha_checkpoint',error,at:1000}});
 for(const e of ['captcha_checkpoint','checkpoint_captcha','captcha_after_cookie_continue_password','configure_blocked_checkpoint_captcha','configure_blocked_captcha_persona','configure_blocked_recaptcha_enterprise','configure_blocked_captcha_checkpoint'])assert.equal(captchaResult(w(e),{}),true);
 for(const e of ['configure_blocked_url_checkpoint','configure_blocked_hacked_review','supervisor_denied:unknown','cookie_session_unconfirmed'])assert.equal(captchaResult(w(e),{}),false);
 assert.equal(captchaResult(w('checkpoint_captcha'),{accountFlags:{captchaCheckpoint:true}}),false);
 for(const key of ['accountCodeEmail','accountCodePhone','accountCodeWhatsapp','whatsappConfirm','passwordChangeRequired'])assert.equal(captchaResult(w('checkpoint_captcha'),{accountFlags:{[key]:true}}),false);
 assert.equal(captchaResult(w('checkpoint_captcha'),{loginFlow:{verifiedAt:2000}}),false);
 assert.equal(captchaResult(w('checkpoint_captcha'),{authenticatedAt:2000}),false);
 assert.equal(captchaResult({provisioningResult:{state:'failed',reason:'captcha_checkpoint',error:'checkpoint_captcha',at:1000}},{}),false);
});
