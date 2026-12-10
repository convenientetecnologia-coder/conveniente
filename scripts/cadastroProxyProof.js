'use strict';
async function prove({rail,port,assertHealthy,noteStage=()=>{},sleep=ms=>new Promise(r=>setTimeout(r,ms))}){
 let last;
 for(let attempt=1;attempt<=3;attempt++){
  assertHealthy();noteStage('proxy_proof_'+attempt);
  try{
   const raw=await rail.proveThroughRail(port);assertHealthy();
   let proof;try{proof=rail.readExit(JSON.parse(raw))}catch{throw Error('cadastro_proxy_proof_unconfirmed')}
   if(!proof?.ip)throw Error('cadastro_proxy_proof_missing');return proof;
  }catch(error){
   last=error;assertHealthy();
   if(!require('./stockProvisionRetry').isTransient(error.message)||attempt===3)throw error;
   await sleep(1000*attempt);
  }
 }
 throw last;
}
module.exports={prove};
