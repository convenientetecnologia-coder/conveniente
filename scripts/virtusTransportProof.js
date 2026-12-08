'use strict';
function transient(error){return /^prove_timeout:(?:proxy_connect|tls|http_headers|http_body)$/.test(error?.message||'')||/^HTTP\/1\.[01] 50[234]\b/.test(error?.message||'')||/^prove_http_status:50[234]$/.test(error?.message||'')||['ECONNRESET','ETIMEDOUT','EPIPE','ECONNREFUSED'].includes(error?.code)}
async function run({prove,healthy,signal,clock=Date.now,sleep=ms=>new Promise(r=>setTimeout(r,ms)),budgetMs=90000,onRetry=()=>{}}){
 const started=clock();
 const assert=()=>{signal?.throwIfAborted();if(!healthy())throw Error('virtus_transport_unhealthy')};
 for(let attempt=1;attempt<=3;attempt++){
  assert();
  try{const result=await prove();assert();return result}catch(error){
   assert();if(!transient(error)||attempt===3||clock()-started>=budgetMs)throw error;
   onRetry({attempt,error:String(error.message||error),elapsedMs:clock()-started});
   await sleep(Math.min(attempt*1000,Math.max(0,budgetMs-(clock()-started))));
  }
 }
}
module.exports={run,transient};
