'use strict';
const CAPTCHA_ERRORS=new Set(['captcha_checkpoint','checkpoint_captcha','captcha_after_cookie_continue_password']);
function captchaResult(want,manifest){
 const r=want?.provisioningResult;
 if(r?.state!=='blocked'||r.reason!=='captcha_checkpoint'||!CAPTCHA_ERRORS.has(r.error))return false;
 if(manifest?.accountFlags?.captchaCheckpoint===true)return false;
 // A later authenticated session supersedes an earlier challenge. A generic
 // checkpoint URL or a transport error is never enough to create this flag.
 const verifiedAt=Math.max(Number(manifest?.authenticatedAt)||0,Number(manifest?.loginFlow?.verifiedAt)||0);
 return verifiedAt<=Number(r.at||0)&&Number(r.at)>0;
}
module.exports={captchaResult};
