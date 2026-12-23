'use strict';
const MAX_ATTEMPTS=5;
function canRetry(result){
 if(!result||result.published||result.publicationUncertain||result.publishClicked===true||result.batchStop||result.canceled||result.limitPosting)return false;
 const reason=String(result.error||result.reason||'');
 if(/rate_limit|limit_posting|account_security|identity|login_required|captcha|banned|profile_paused|browser_disconnected|batch_watchdog|proxy_unhealthy/i.test(reason))return false;
 // Retry only failures before a publish click. A transient resolver/connection
 // failure or lost input focus must not discard the rest of the account's batch.
 if(/\bERR_(?:NAME_NOT_RESOLVED|DNS_TIMED_OUT|DNS_SERVER_FAILED|CONNECTION_RESET|CONNECTION_CLOSED|CONNECTION_REFUSED|CONNECTION_TIMED_OUT|TIMED_OUT|INTERNET_DISCONNECTED|NETWORK_CHANGED|ADDRESS_UNREACHABLE|EMPTY_RESPONSE|ABORTED)\b|^navigation_input_focus_lost$/i.test(reason))return true;
 return result.retryable===true||/photo_(?:upload|preview|network|invalid|http)|robe_(?:location|category|condition|optional_field)_|create_form_not_ready|compose_control_not_ready|Node is detached|Execution context was destroyed|Cannot find context|waiting for selector|not clickable|timeout/i.test(reason);
}
async function run({publish,shouldStop=async()=>null,wait=ms=>new Promise(r=>setTimeout(r,ms)),random=Math.random,onEvent=()=>{},maxAttempts=MAX_ATTEMPTS}){
 const limit=Math.max(1,Math.min(MAX_ATTEMPTS,Math.floor(maxAttempts)||MAX_ATTEMPTS));
 let result;
 for(let attempt=1;attempt<=limit;attempt++){
  const stop=await shouldStop();if(stop)return {...result,ok:false,published:false,reason:stop,error:stop,retryAttempts:attempt-1,retryExhausted:false};
  result=await publish({attempt,maxAttempts:limit});
  if(result?.published){
   if(attempt>1)onEvent({step:'robe_item_retry_recovered',attempts:attempt,consecutiveErrors:0});
   return {...result,retryAttempts:attempt,retryExhausted:false};
  }
  if(!canRetry(result))return {...result,retryAttempts:attempt,retryExhausted:false};
  if(attempt===limit){onEvent({step:'robe_item_retry_exhausted',attempts:attempt,reason:result.error||result.reason});return {...result,retryAttempts:attempt,retryExhausted:true};}
  const delayMs=Math.min(90000,15000*attempt+Math.floor(random()*15001));
  onEvent({step:'robe_item_retry',attempt,nextAttempt:attempt+1,maxAttempts:limit,delayMs,reason:result.error||result.reason});
  await wait(delayMs);
 }
 return result;
}
module.exports={MAX_ATTEMPTS,canRetry,run};
