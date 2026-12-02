'use strict';
const terminal=status=>['released','canceled','expired','unknown','failed'].includes(status?.state);
// An uncertain business result is history, not a permanent account lock.
// Only the old transport must be closed before starting a new attempt.
async function reconcile({client,old,status,signal,onWait=()=>{},clock=Date.now,pause=ms=>new Promise(r=>setTimeout(r,ms)),timeoutMs=60000}){
 if(terminal(status))return status;
 signal?.throwIfAborted();
 if(status.state==='queued')status=await client.controlRequest('/'+old.operationId+'/cancel-queued',{expectedState:'queued'});
 else if(['granted','activating','active','grace'].includes(status.state)){
  if(!status.leaseId||!Number.isSafeInteger(status.leaseGeneration)||!status.carrierGeneration)throw Error('cp2_previous_attempt_identity_missing');
  status=await client.controlRequest('/'+old.operationId+'/cancel',{leaseId:status.leaseId,leaseGeneration:status.leaseGeneration,carrierGeneration:status.carrierGeneration,businessResult:old.result==='confirmed'?'confirmed':old.sent?'unknown':'not_started'});
 }
 const deadline=clock()+timeoutMs;
 while(!terminal(status)){
  signal?.throwIfAborted();
  if(clock()>=deadline)throw Error('cp2_previous_attempt_transport_not_closed');
  onWait({state:'waiting_previous_transport_close',operationId:old.operationId});
  await pause(Math.min(500,Math.max(1,deadline-clock())));
  status=await client.request('/'+old.operationId,undefined,signal);
 }
 return status;
}
module.exports={reconcile,terminal};
