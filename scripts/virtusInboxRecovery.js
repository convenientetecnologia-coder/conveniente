'use strict';
const attempts=new WeakMap();
function stalled(result){
 const d=result?.details;
 return result?.ok===false&&result.state==='incomplete'&&result.reason==='virtus_inbox_not_settled'&&
  ['loading','rows_unmounted'].includes(d?.reason)&&d.waitedMs>=90000&&d.unchangedMs>=60000&&
  d.freshNetwork===true&&d.pendingRelevant===0;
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
 onRecovery({reason:'stalled_marketplace_list',waitedMs:result.details.waitedMs,unchangedMs:result.details.unchangedMs});
 await page.reload({waitUntil:'domcontentloaded',timeout:120000});
 require('./interactionLease').assert(page);
 // Re-enter the folder and repeat all account, document, network and inbox
 // checks. A reload never approves the visit or resets business delivery.
 return prepare();
}
module.exports={run,stalled};
