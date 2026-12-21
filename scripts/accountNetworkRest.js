'use strict';
const MIN_MS=60000,MAX_MS=180000;
const memory=new Map();
function until(manifest,account){return Math.max(Number(manifest?.virtusDirectNetworkRest?.notBefore)||0,memory.get(account)||0);}
function assertAllowed(manifest,account,now=Date.now()){
 const retryAt=until(manifest,account);if(retryAt>now)throw Object.assign(Error('direct_network_rest'),{code:'DIRECT_NETWORK_REST',deferred:true,retryAt});
}
async function afterClosed(account,browser,{store=require('./manifestStore'),clock=Date.now,random=Math.random,onEvent=()=>{}}={}){
 if(!require('./robeBatchSignal').pending(browser))return null;
 if(browser.isConnected?.())throw Error('network_rest_requires_closed_5g');
 let decision=browser.__ctDirectNetworkRest;
 if(!decision){const closedAt=clock(),delayMs=MIN_MS+Math.min(MAX_MS-MIN_MS,Math.floor(Math.max(0,random())*(MAX_MS-MIN_MS+1)));decision={closedAt,delayMs,notBefore:closedAt+delayMs,reason:'inbound_during_batch'};browser.__ctDirectNetworkRest=decision;}
 memory.set(account,decision.notBefore);
 await store.update(account,manifest=>{manifest.virtusDirectNetworkRest=decision;return manifest});
 browser.__ctRobeBatchSignal.closed=true;
 try{onEvent({event:'account_5g_direct_rest',nome:account,...decision})}catch{}
 return decision;
}
module.exports={MIN_MS,MAX_MS,until,assertAllowed,afterClosed};
