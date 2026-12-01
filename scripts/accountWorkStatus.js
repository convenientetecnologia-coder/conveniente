'use strict';
function assess({ctrl,want={},flags={},loginFlow,authenticatedAt=0,batchHeld=false}={}){
 const session=ctrl?.browser?.__ctVirtusProxy,snapshot=session?.snapshot()||null;
 const inbox=snapshot?.lastInbox;
 const proofAt=Math.max(Number(authenticatedAt)||0,inbox?.ok===true?Number(inbox.at)||0:0);
 const loginStatus=require('./loginFlowState').summarize({...flags,loginFlow,authenticatedAt:proofAt});
 let reason=null;
 if(!ctrl)reason='browser_closed';
 else if(want.provisioningPending||['blocked','failed'].includes(want.provisioningResult?.state))reason='cadastro_unresolved';
 else if(ctrl.configurando)reason='configuring';
 else if(ctrl.humanControl||want.humanHold||snapshot?.humanHeld)reason='human_hold';
 else if(['banned','captchaCheckpoint','marketplaceDisabled','twoFactor','idVirtus','identityRequired','identitySubmitted','whatsappConfirm','accountCodePhone','accountCodeWhatsapp','accountCodeEmail'].some(k=>flags[k]===true))reason='account_restriction';
 else if(session&&batchHeld)reason='opening_batch';
 else if(session&&inbox?.ok!==true)reason=inbox?.reason||'inbox_not_verified';
 else if(loginStatus)reason='login_unresolved';
 else if(!ctrl.trabalhando)reason='automation_stopped';
 return {working:reason===null,virtusOnline:reason===null&&!!ctrl?.virtus,reason,loginStatus};
}
module.exports={assess};
