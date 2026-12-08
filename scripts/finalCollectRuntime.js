'use strict';

// Wait without touching the browser while another owner finishes this account.
// The caller retains its request deadline, including a resolver that hangs.
async function resolve({resolveRunner,isBusy,expiresAt,clock=Date.now,
  sleep=ms=>new Promise(r=>setTimeout(r,ms)),onWait=()=>{}}){
 let notified=false;
 for(;;){
  if(clock()>=expiresAt)throw Error('final_collect_runtime_deadline');
  // The worker resolver reuses an existing runtime before its busy guard.
  // Preserve that path: a Robe callback can itself be waiting for admission.
  const runner=await resolveRunner();
  if(runner||!isBusy())return runner;
  if(!notified){onWait();notified=true}
  await sleep(Math.min(250,Math.max(1,expiresAt-clock())));
 }
}

module.exports={resolve};
