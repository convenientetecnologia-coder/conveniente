'use strict';
const CAPTCHA_ERRORS=new Set(['captcha_checkpoint','checkpoint_captcha','captcha_after_cookie_continue_password','configure_blocked_checkpoint_captcha','configure_blocked_captcha_persona','configure_blocked_recaptcha_enterprise','configure_blocked_captcha_checkpoint']);
function captchaResult(want,manifest){
 const r=want?.provisioningResult;
 if(r?.state!=='blocked'||r.reason!=='captcha_checkpoint'||!CAPTCHA_ERRORS.has(r.error))return false;
 if(manifest?.accountFlags?.captchaCheckpoint===true)return false;
 const flags=manifest?.accountFlags||{};
 if(flags.recaptchaError===true)return false;
 if(flags.accountCodeEmail||flags.accountCodePhone||flags.accountCodeWhatsapp||flags.whatsappConfirm||flags.passwordChangeRequired)return false;
 // A later authenticated session supersedes an earlier challenge. A generic
 // checkpoint URL or a transport error is never enough to create this flag.
 const verifiedAt=Math.max(Number(manifest?.authenticatedAt)||0,Number(manifest?.loginFlow?.verifiedAt)||0);
 return verifiedAt<=Number(r.at||0)&&Number(r.at)>0;
}
const WHATSAPP_ERRORS=new Set(['whatsapp_confirm','still_login_required:whatsapp_confirm']);
function isWhatsappError(error){return WHATSAPP_ERRORS.has(error);}
function whatsappResult(want,manifest){
 const r=want?.provisioningResult,flow=manifest?.loginFlow||{},flags=manifest?.accountFlags||{};
 if(r?.state!=='blocked'||r.reason!=='whatsapp_confirm'||!isWhatsappError(r.error))return null;
 if(want.active===true||want.humanHold===true||want.manualHuman?.source==='operator'||want.provisioningPending===true)return null;
 if(['whatsappConfirm','accountCodeEmail','accountCodePhone','accountCodeWhatsapp','passwordChangeRequired','captchaCheckpoint','recaptchaError','banned','marketplaceDisabled','idVirtus','identityRequired','identitySubmitted','twoFactor','appealSubmitted'].some(k=>flags[k]===true))return null;
 const at=Number(r.at)||0,submittedAt=Number(flow.submittedAt)||0;
 if(at<=0||flow.stage!=='incomplete'||flow.error!==r.error||flow.credentialsSubmitted!==true||submittedAt<=0||submittedAt>at||!(Number(flow.at)>0)||Number(flow.at)>at)return null;
 if(Math.max(Number(manifest?.authenticatedAt)||0,Number(flow.verifiedAt)||0)>=at)return null;
 return {at,reason:r.error};
}
function markWhatsapp(manifest,{at,reason,source},recordedAt=Date.now()){
 if(manifest?.accountFlags?.whatsappConfirm===true)return manifest;
 return {...manifest,accountFlags:{...manifest?.accountFlags,whatsappConfirm:true,whatsappConfirmAt:at,whatsappConfirmReason:reason,whatsappConfirmSource:source},
  accountCodeConfirmation:{recordedAt,source,originalAt:at,reason}};
}
module.exports={captchaResult,isWhatsappError,whatsappResult,markWhatsapp};
