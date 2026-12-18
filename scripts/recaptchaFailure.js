'use strict';
// Operational result only. This module never reads a page or solves a challenge.
const CODE='recaptcha_error';
function is(error){return /^(?:recaptcha_error)(?:$|:)/i.test(String(error||''));}
function result(cause,{submitted=true,entry}={}){
 return {ok:false,error:CODE,terminal:CODE,submitted:submitted===true,...(entry?{entry}:{}),recaptchaCause:String(cause||'recaptcha_failed').slice(0,160)};
}
function clearFlags(flags){
 return Object.fromEntries(Object.entries(flags||{}).filter(([key])=>!key.startsWith('recaptchaError')));
}
function mark(manifest,failure,at=Date.now()){
 const man={...manifest},flags={...man.accountFlags};
 const previousCaptcha=Object.fromEntries(Object.entries(flags).filter(([key])=>key.startsWith('captchaCheckpoint')));
 for(const key of Object.keys(previousCaptcha))delete flags[key];
 for(const key of Object.keys(flags))if(key.startsWith('loginRemediateFailed')||['loginRequired','loginReason','loginRequiredAt'].includes(key))delete flags[key];
 man.accountFlags={...flags,recaptchaError:true,recaptchaErrorAt:at,recaptchaErrorReason:String(failure.recaptchaCause||failure.error||CODE).slice(0,160)};
 if(Object.keys(previousCaptcha).length)man.recaptchaErrorPreviousCaptcha={at,flags:previousCaptcha};
 return man;
}
function hold(want,failure,at=Date.now()){
 const {provisioningWaitReason,provisioningLastError,...keep}=want||{};
 return {...keep,active:false,virtus:'off',provisioningPending:false,provisioningNextAt:0,
  provisioningResult:{state:'failed',reason:CODE,error:CODE,cause:String(failure.recaptchaCause||CODE).slice(0,160),at}};
}
function protects(flags={}){return flags.recaptchaError===true||is(flags.loginReason);}
module.exports={CODE,is,result,clearFlags,mark,hold,protects};
