'use strict';
// Two complete eligibility checks per day; never claim a renewal or infer that
// cookies/account failed from an unavailable final button.
async function record(nome,{snapshot,healthy=true,nowMs=Date.now(),store=require('./manifestStore')}={}){
 if(!snapshot?.hasHeader||snapshot.availabilityChecked!==true||snapshot.loading||snapshot.offline||snapshot.renewBtn?.enabled||healthy!==true)return null;
 const day=require('./marketplaceRenewPlan').todaySaoPaulo(nowMs);let attempts=0;
 await store.update(nome,m=>{m=m||{};const f=m.accountFlags=m.accountFlags||{};
  const batch=m.marketplaceRenewBatch?.state==='pending'?m.marketplaceRenewBatch.batchId:null;
  const key=batch?day+':'+batch:day;
  attempts=(f.marketplaceRenewAvailabilityKey||f.marketplaceRenewAvailabilityDay)===key?Number(f.marketplaceRenewAvailabilityAttempts||0)+1:1;
  f.marketplaceRenewAvailabilityKey=key;
  f.marketplaceRenewAvailabilityDay=day;f.marketplaceRenewAvailabilityAttempts=attempts;f.marketplaceRenewAvailabilityAt=nowMs;
  f.marketplaceRenewAvailabilityOutcome=attempts>=2?'final_unavailable_today':'retry_pending';
  return m;
 });
 return {ok:attempts>=2,renewed:false,renewedCount:0,reason:attempts>=2?'renew_final_unavailable_today':'renew_final_retry_pending',error:null,eligibilityChecks:attempts};
}
module.exports={record};
