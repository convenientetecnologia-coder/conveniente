'use strict';
const HOLD_MS=24*60*60*1000,RECHECK_MIN_AGE_MS=100*60*1000;
function state(man={},now=Date.now()){
 const f=man.accountFlags||{},saved=man.marketplaceIdentity;
 if(saved?.state==='clear')return {...saved,pending:false,holdUntil:0};
 if(saved?.state==='pending')return {...saved,pending:true,holdUntil:saved.submittedAt?Number(saved.submittedAt)+HOLD_MS:0};
 // Migration uses the actual prior submission timestamp, never midnight or the
 // installation time. A historic marker cannot prove Marketplace release.
 let submittedAt=Number(f.robeIdDocDoneAt)||0;
 if(!submittedAt&&/^\d{4}-\d{2}-\d{2}$/.test(f.robeIdDocDoneDay||''))submittedAt=Date.parse(f.robeIdDocDoneDay+'T00:00:00-03:00');
 if(submittedAt)return {state:'pending',phase:'awaiting_review',pending:true,submittedAt,holdUntil:submittedAt+HOLD_MS,legacy:true,probe:null};
 return {state:'clear',pending:false,holdUntil:0};
}
function submitted(man,{now=Date.now(),day,source='auto',city}={}){
 const old=state(man,now);man.accountFlags=man.accountFlags||{};
 man.accountFlags.robeIdDocDoneAt=now;if(day)man.accountFlags.robeIdDocDoneDay=day;
 man.marketplaceIdentity={state:'pending',phase:'awaiting_review',submittedAt:now,submittedDay:day||null,source,city:city||old.city||man.lastRobeSubmission?.city||null,recoveryPost:null};
 man.robeCooldownUntil=Math.max(Number(man.robeCooldownUntil)||0,now+HOLD_MS);
 man.robeCooldownRemainingMs=0;man.robePauseReason='identity_review';
 return man;
}
function required(man,{now=Date.now(),source='seller_listing',city}={}){
 const old=state(man,now);man.marketplaceIdentity={...old,state:'pending',phase:'action_required',requiredAt:now,source,city:city||old.city||man.lastRobeSubmission?.city||null,lastCheck:{at:now,decision:'required',source}};return man;
}
function holdUntil(man,now=Date.now()){const s=state(man,now);return s.pending?Math.max(0,s.holdUntil):0;}
function recoveryPost(man,now=Date.now()){
 const s=state(man,now),at=Number(s.recoveryPost?.at||s.probe?.createdAt)||0;
 return at>=s.holdUntil&&at>0&&at<=now?{at}:null;
}
function rememberRecoveryPost(man,{now=Date.now(),at=Number(man.lastRobeSubmission?.confirmedAt)||0}={}){
 const s=state(man,now);if(!s.pending||now<s.holdUntil||recoveryPost(man,now)||at<=0||at<s.holdUntil||at>now)return man;
 man.marketplaceIdentity={...s,recoveryPost:{at}};delete man.marketplaceIdentity.probe;
 return man;
}
function readyToRecheck(man,now=Date.now()){
 const s=state(man,now),latest=Number(man.lastRobeSubmission?.confirmedAt)||0;
 const requiredAt=Math.max(Number(s.submittedAt)||0,Number(s.requiredAt)||0);
 return !!(s.pending&&now>=s.holdUntil&&latest>requiredAt&&latest>0&&latest<=now);
}
function confirmDateClear(man,{now=Date.now(),days,listReady,noAction}={}){
 if(!readyToRecheck(man,now)||listReady!==true||noAction!==true||!Array.isArray(days)||!days.length)return man;
 const s=state(man,now);man.marketplaceIdentity={...s,state:'clear',clearedAt:now,clearEvidence:{source:'seller_date_scan',days},lastCheck:{at:now,decision:'clear',source:'seller_date_scan',days}};
 if(man.accountFlags)for(const key of ['marketplaceDocError','marketplaceDocErrorAt','marketplaceDocErrorReason','marketplaceDocErrorText'])delete man.accountFlags[key];
 delete man.marketplaceIdentity.probe;return man;
}
module.exports={HOLD_MS,RECHECK_MIN_AGE_MS,state,submitted,required,holdUntil,recoveryPost,rememberRecoveryPost,readyToRecheck,confirmDateClear};
