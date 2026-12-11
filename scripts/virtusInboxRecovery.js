'use strict';
const attempts=new WeakMap();
function stalled(result){
 const d=result?.details;
 return result?.ok===false&&result.state==='incomplete'&&result.reason==='virtus_inbox_not_settled'&&
  d?.waitedMs>=90000&&d.unchangedMs>=60000&&d.freshNetwork===true&&(
   ['loading','rows_unmounted'].includes(d.reason)&&d.pendingRelevant===0||
   // A request left over from an earlier chair can remain pending in Chrome
   // indefinitely. Do not discard its evidence or approve the inbox: replace
   // the stuck document once on this healthy chair, then run every check again.
   d.ready===true&&d.reason==='ready'&&d.pendingRelevant>0&&
   Number.isFinite(d.connectionAgeMs)&&d.connectionAgeMs>0&&
   d.pendingRequests?.length>0&&d.pendingRequests.length===d.rawPending&&
   d.pendingRequests.every(p=>Number.isFinite(p.ageMs)&&p.ageMs>d.connectionAgeMs+1000)
  );
}
async function run({page,prepare,onRecovery=()=>{},clock=Date.now,cooldownMs=600000}){
 const result=await prepare();
 if(!stalled(result)||typeof page?.reload!=='function')return result;
 const session=page.__ctVirtusProxySession||page.browser?.()?.__ctVirtusProxy;
 const key=session?.snapshot()?.operationId||null,previous=attempts.get(page),now=clock();
 if(previous&&(key?previous.key===key:now-previous.at<cooldownMs))return result;
 require('./interactionLease').assert(page);
 if(!await page.evaluate(()=>navigator.onLine===true))return result;
 require('./interactionLease').assert(page);
 attempts.set(page,{key,at:now});
 onRecovery({reason:result.details.reason==='ready'?'orphan_requests_from_prior_chair':'stalled_marketplace_list',waitedMs:result.details.waitedMs,unchangedMs:result.details.unchangedMs});
 await page.reload({waitUntil:'domcontentloaded',timeout:120000});
 require('./interactionLease').assert(page);
 // Re-enter the folder and repeat all account, document, network and inbox
 // checks. A reload never approves the visit or resets business delivery.
 return prepare();
}
module.exports={run,stalled};
