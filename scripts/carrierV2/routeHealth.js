'use strict';
const FATAL=new Set(['unauthorized','stale_generation','lease_expired','not_active','revoked','protocol_error','backpressure','duplicate_connection','open_executor_context_mismatch']);
function flowError(op,error,session,now=Date.now()){
 const code=String(error?.code||error?.message||'flow_failed').slice(0,160);
 op.flowErrors=Math.min(1000000,(Number(op.flowErrors)||0)+1);
 op.lastFlowError={at:now,code};
 // One failed HTTP/TLS connection is not loss of the multiplexed route.
 // The browser retries that resource; DOM/business confirmation still decides success.
 if(session.closed||FATAL.has(code))op.transportError=code;
}
module.exports={flowError};
