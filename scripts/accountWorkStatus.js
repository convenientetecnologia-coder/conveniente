'use strict';
function assess({ctrl,want={},flags={},loginFlow,stockAccountId,authenticatedAt=0,batchHeld=false,quarantineUntil=0,now=Date.now()}={}){
 const session=ctrl?.browser?.__ctVirtusProxy,snapshot=session?.snapshot()||null;
 const inbox=snapshot?.lastInbox;
 const proofAt=Math.max(Number(authenticatedAt)||0,inbox?.ok===true?Number(inbox.at)||0:0);
 const loginStatus=require('./loginFlowState').summarize({...flags,loginFlow,stockAccountId,provisioningPending:want.provisioningPending,provisioningResult:want.provisioningResult,authenticatedAt:proofAt});
 let reason=null;
 if(Math.max(Number(quarantineUntil)||0,Number(ctrl?.browser?.__ctAccountQuarantine?.until)||0)>now)reason='rate_limited_quarantine';
 else if(!ctrl)reason='browser_closed';
 else if(want.provisioningPending||['blocked','failed'].includes(want.provisioningResult?.state))reason='cadastro_unresolved';
 else if(ctrl.configurando)reason='configuring';
 else if(ctrl.humanControl||want.humanHold||snapshot?.humanHeld)reason='human_hold';
 else if(['banned','captchaCheckpoint','marketplaceDisabled','twoFactor','idVirtus','identityRequired','identitySubmitted','whatsappConfirm','accountCodePhone','accountCodeWhatsapp','accountCodeEmail','passwordChangeRequired'].some(k=>flags[k]===true))reason='account_restriction';
 else if(session&&batchHeld)reason='opening_batch';
 else if(session&&inbox?.ok!==true)reason=inbox?.reason||'inbox_not_verified';
 else if(session&&snapshot.state==='waiting'&&snapshot.lastTurn?.requestedAt>0&&now-snapshot.lastTurn.requestedAt>Math.max(1800000,2*(Number(snapshot.rotation?.coldIntervalMs)||0))&&Math.max(Number(inbox?.at)||0,Number(snapshot.lastCheckedAt)||0)<=snapshot.lastTurn.requestedAt)reason='virtus_visit_stalled';
 else if(loginStatus)reason='login_unresolved';
 else if(!ctrl.trabalhando)reason='automation_stopped';
 return {working:reason===null,virtusOnline:reason===null&&!!ctrl?.virtus,reason,loginStatus};
}
module.exports={assess};
