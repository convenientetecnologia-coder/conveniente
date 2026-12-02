'use strict';
const HOLD_MS=24*60*60*1000,PROBE_MIN_AGE_MS=15*60*1000;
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
 man.marketplaceIdentity={state:'pending',phase:'awaiting_review',submittedAt:now,submittedDay:day||null,source,city:city||old.city||man.lastRobeSubmission?.city||null,probe:null};
 man.robeCooldownUntil=Math.max(Number(man.robeCooldownUntil)||0,now+HOLD_MS);
 man.robeCooldownRemainingMs=0;man.robePauseReason='identity_review';
 return man;
}
function required(man,{now=Date.now(),source='seller_listing',city}={}){
 const old=state(man,now);man.marketplaceIdentity={...old,state:'pending',phase:'action_required',requiredAt:now,source,city:city||old.city||man.lastRobeSubmission?.city||null};return man;
}
function holdUntil(man,now=Date.now()){const s=state(man,now);return s.pending?Math.max(0,s.holdUntil):0;}
function rememberProbe(man,{now=Date.now(),listingId,title,city,replace=false}={}){
 const s=state(man,now);if(!s.pending||now<s.holdUntil||s.probe&&!replace)return man;
 if(!/^\d{5,}$/.test(String(listingId||'')))return man;
 if(s.probe?.listingId===String(listingId))return man;
 man.marketplaceIdentity={...s,state:'pending',probe:{listingId:String(listingId),title:String(title||''),city:city||s.city||null,createdAt:now}};
 return man;
}
function confirmClear(man,{listingId,now=Date.now(),source}={}){
 const s=state(man,now);
 if(!s.pending||!s.probe||s.probe.listingId!==String(listingId)||now-s.probe.createdAt<PROBE_MIN_AGE_MS)return man;
 man.marketplaceIdentity={...s,state:'clear',clearedAt:now,clearEvidence:{listingId:String(listingId),source:source||'seller_listing_card'}};
 return man;
}
function verdict(probe,evidence,now=Date.now()){
 if(!probe||now-probe.createdAt<PROBE_MIN_AGE_MS)return 'maturing';
 if(!evidence?.found||evidence.listingId!==probe.listingId||evidence.ownListing!==true)return 'unknown';
 if(evidence.identityRequired===true)return 'required';
 if(evidence.pending||evidence.rejected||evidence.duplicate||evidence.underReview)return 'unknown';
 return evidence.identityRequired===false&&evidence.cardReady===true?'clear':'unknown';
}
module.exports={HOLD_MS,PROBE_MIN_AGE_MS,state,submitted,required,holdUntil,rememberProbe,confirmClear,verdict};
