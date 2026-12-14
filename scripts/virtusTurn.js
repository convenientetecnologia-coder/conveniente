'use strict';
// One account's persistent browser; all remote capacity belongs to the CT lease.
class VirtusTurn {
 constructor({acquire,rail,prove,clock=Date.now,onState=()=>{},onTrace=async()=>{},beforeDisconnect=async()=>{}}){this.acquire=acquire;this.rail=rail;this.prove=prove;this.clock=clock;this.onState=onState;this.onTrace=onTrace;this.beforeDisconnect=beforeDisconnect;this.state='offline';this.closed=false;this.tail=Promise.resolve();this.lease=null;this.lastCheckedAt=0;this.lastTurn=null;this.failure=null;this.abort=new AbortController();this.pendingAdmissions=new Set();}
 snapshot(){return {state:this.state,lastCheckedAt:this.lastCheckedAt,lastTurn:this.lastTurn?{...this.lastTurn}:null,failure:this.failure,operationId:this.lease?.operationId||null,offlinePlanned:!this.closed&&this.state!=='online',traffic:this.rail.trafficSnapshot()}}
 set(state){this.state=state;this.onState(this.snapshot())}
 cancelWaitingObservation(){for(const admission of this.pendingAdmissions)if(!admission.granted&&['warm','observe','engaged'].includes(admission.intent))admission.abort.abort(Error('virtus_observation_superseded_by_human'));}
 async reconcileTransport(){
  if(!this.closed||this.abort.signal.aborted||this.actionPending||!this.recoveryLease)return false;
  if(!this.recoveryReleased){
   if(typeof this.recoveryLease.reconcileClosed!=='function')return false;
   if(!await this.recoveryLease.reconcileClosed())return false;
  }
  this.recoveryLease=null;this.recoveryReleased=false;this.closed=false;this.lastCheckedAt=0;this.set('offline');
  try{await this.onTrace({...this.lastTurn,outcome:'transport_reconciled',checkConfirmed:false,endedAt:this.clock()})}catch{}
  return true;
 }
 run(intent,action,{signal,lease:borrowedLease,readOnly=false,beforeAcquire,acquire}={}){
  if(this.closed)return Promise.reject(Error('virtus_turn_closed'));
  // Register before the promise callback starts. A ready reply can arrive in
  // that same event-loop turn, before state becomes "waiting".
  const admission={intent,abort:new AbortController(),granted:!!borrowedLease};this.pendingAdmissions.add(admission);
  const task=this.tail.catch(()=>{}).then(async()=>{
   if(this.closed)throw Error('virtus_turn_closed');this.abort.signal.throwIfAborted();admission.abort.signal.throwIfAborted();signal?.throwIfAborted();
   // A job can wait behind a visit whose eventual release starts a new pause.
   // Recheck just before admission, without changing the prior turn evidence,
   // touching the browser or asking the CT for another chair.
   const deferred=beforeAcquire?.();if(deferred?.deferred===true)return deferred;
   this.lastTurn={intent,requestedAt:this.clock(),outcome:'waiting'};const trafficBefore=this.rail.trafficSnapshot();this.set('waiting');
   const localAbort=admission.abort;this.currentAbort=localAbort;this.currentIntent=intent;
   const combined=AbortSignal.any([this.abort.signal,localAbort.signal,...(signal?[signal]:[])]);
   try{
    combined.throwIfAborted();this.lease=borrowedLease||await (acquire||this.acquire)({intent,signal:combined,readOnly});admission.granted=true;
    this.lastTurn.acquiredAt=this.clock();this.lastTurn.operationId=this.lease.operationId||null;this.lastTurn.outcome='acquired';
    if(this.closed)throw Error('virtus_turn_closed');combined.throwIfAborted();
    // A persistent Chrome can retry sockets independently of page offline mode.
    // Admit only the exit-proof endpoint until this exact chair is proved.
    this.rail.flip(this.lease.hop,{proofHost:'api.ipify.org'});
    await require('./virtusTransportProof').run({prove:()=>this.prove(),healthy:()=>this.lease?.snapshot().healthy!==false,signal:combined,clock:this.clock,onRetry:result=>{this.lastTurn.proofRetry=result;this.onState(this.snapshot())}});
    this.lastTurn.provedAt=this.clock();this.lastTurn.outcome='working';
    if(this.lease.snapshot().healthy===false)throw Error('virtus_transport_unhealthy');
    combined.throwIfAborted();
    this.rail.allowTraffic?.();
    this.set('online');let healthTimer;
    try{
      const unhealthy=new Promise((_,reject)=>{healthTimer=setInterval(()=>{
        const health=this.lease?.snapshot();
        if(health?.healthy===false){
          this.lastTurn.transportStatusError=health.statusError||null;
          this.lastTurn.transportStatusAgeMs=health.statusAgeMs??null;
          this.lastTurn.transportHeartbeatError=health.routeHealth?.heartbeatError||null;
          this.lastTurn.transportError=health.routeHealth?.transportError||null;
          this.lastTurn.transportLastFlowError=health.routeHealth?.lastFlowError||null;
          this.closed=true;this.rail.flip(null);reject(Error('virtus_transport_lost_during_turn'));
        }
      },250);healthTimer.unref?.()});
      this.actionPending=true;
      const actionTask=Promise.resolve().then(()=>action(this.lease)).finally(()=>{this.actionPending=false});
      const result=await Promise.race([actionTask,unhealthy]);
      this.lastTurn.actionEndedAt=this.clock();this.lastTurn.outcome=result?.ok===false?'incomplete':'action_completed';this.lastTurn.reason=result?.reason||result?.error||result?.state||null;this.failure=result?.ok===false?String(this.lastTurn.reason||'visit_incomplete'):null;
      if(['warm','observe','engaged'].includes(intent)&&result?.ok===true){this.lastCheckedAt=this.clock();this.lastTurn.checkConfirmed=true;}return result;
    }finally{clearInterval(healthTimer)}

   }catch(error){this.failure=String(error.message||error);this.lastTurn.outcome='failed';this.lastTurn.reason=this.failure;throw error}
   finally{
    const proofGate=this.rail.proofGateSnapshot?.();if(proofGate)this.lastTurn.proofBlockedConnections=proofGate.blocked;
    // Disconnect browser sockets BEFORE releasing the seat. No direct fallback.
    try{await this.beforeDisconnect()}catch(error){this.failure=String(error.message||error)}finally{this.rail.flip(null);this.set('releasing')}
    try{if(this.lease){await this.lease.close();if(this.closed){this.recoveryLease=this.lease;this.recoveryReleased=true}}}
    catch(error){this.recoveryLease=this.lease;this.recoveryReleased=false;this.failure=String(error.message||error);this.lastTurn.outcome='release_unconfirmed';this.lastTurn.reason=this.failure;this.closed=true;this.set('blocked');throw error}
    finally{this.lease=null;this.lastTurn.endedAt=this.clock();const after=this.rail.trafficSnapshot();this.lastTurn.up=Math.max(0,(after.proxyUp||0)-(trafficBefore.proxyUp||0));this.lastTurn.down=Math.max(0,(after.proxyDown||0)-(trafficBefore.proxyDown||0));if(this.state!=='blocked')this.set(this.closed?'closed':'offline');try{await this.onTrace({...this.lastTurn})}catch{}}
   }
  });const settled=task.finally(()=>this.pendingAdmissions.delete(admission));this.tail=settled.catch(()=>{});return settled;
 }
 async close(){this.closed=true;this.abort.abort(Error('virtus_turn_closed'));this.rail.flip(null);await this.tail;await this.rail.close();this.set('closed')}
}
module.exports={VirtusTurn};
