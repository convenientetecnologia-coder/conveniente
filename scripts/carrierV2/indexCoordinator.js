'use strict';
const priority=job=>job.intent==='human'?300:job.purpose==='provision'?250:job.urgent?200:job.intent==='reply'?120:job.intent==='warm'?60:job.intent==='engaged'?30:0;
const primary=job=>['virtus','publish','provision'].includes(job.purpose);
class Coordinator{
 constructor({acquire,clock=Date.now,audit=()=>{},limit=2000,stallMs=180000,queuedYieldMs=30000,fairWaitMs=300000,priorityBurst=2,openingPending=()=>false}={}){
  this.acquire=acquire||(async options=>{const operations=require('./accountOperation');await operations.ensureConfig();return operations.begin({...options,_indexOwned:true})});this.clock=clock;this.audit=audit;this.limit=limit;
  this.jobs=new Map();this.acquiring=null;this.activeAccounts=new Set();this.scheduled=false;this.sweeping=false;this.stallMs=stallMs;this.queuedYieldMs=queuedYieldMs;this.nextAfterYield=null;this.openingPending=openingPending;
  this.fairWaitMs=fairWaitMs;this.priorityBurst=priorityBurst;this.priorityGrants=0;this.repairGrants=0;this.sequence=0;
 }
 event(event,job,extra={}){try{this.audit({ts:this.clock(),event:'proxy_index_'+event,nome:job.nome,purpose:job.purpose,intent:job.intent,jobId:job.id,operationId:job.handle?.operationId,...extra})}catch{}}
 public(job){return {ok:true,ticket:job.id,state:job.state,error:job.error||null,operationId:job.handle?.operationId||null,...(job.state==='granted'?{hop:job.handle.hop,snapshot:job.handle.snapshot()}:{}),...(job.state==='closed'?{closed:true}:{})}}
 enqueue(input,owner,{ready=async()=>true,alive=()=>true}={}){
  if(!/^[a-f0-9-]{36}$/i.test(input.id||'')||!String(input.nome||'').trim()||!['virtus','publish','id','renew','provision'].includes(input.purpose)||!['warm','observe','engaged','reply','human'].includes(input.intent||'observe'))throw Error('invalid_proxy_job');
  if(input.batchSize!==undefined&&(input.purpose!=='publish'||!Number.isSafeInteger(input.batchSize)||input.batchSize<1||input.batchSize>20))throw Error('invalid_proxy_batch');
  const existing=this.jobs.get(input.id);if(existing){this.owned(input.id,owner);if(existing.nome!==input.nome||existing.purpose!==input.purpose||existing.intent!==(input.intent||'observe')||existing.batchSize!==input.batchSize)throw Error('proxy_job_conflict');existing.seen=this.clock();return this.public(existing)}
  this.prune();if(this.jobs.size>=this.limit)throw Error('proxy_index_queue_full');
  const job={id:input.id,nome:input.nome,purpose:input.purpose,batchSize:input.batchSize,intent:input.intent||'observe',urgent:input.urgent===true&&input.purpose==='virtus'&&input.intent==='reply',hotUntil:Number(input.hotUntil)||0,messageIsolation:input.messageIsolation===true,observationRecovery:input.observationRecovery===true,authenticationRecovery:input.authenticationRecovery===true,owner,ready,alive,at:this.clock(),seen:this.clock(),state:'queued',abort:new AbortController(),tail:Promise.resolve()};
  job.sequence=this.sequence++;
  this.jobs.set(job.id,job);this.event('queued',job);if(job.urgent&&this.acquiring&&!this.acquiring.urgent&&!this.acquiring.handle&&this.acquiring.purpose!=='provision'&&this.acquiring.intent!=='human'){this.acquiring.requeueAfterYield=true;this.acquiring.abort.abort(Error('proxy_priority_yield'));this.event('priority_yield',this.acquiring,{forJob:job.id})}this.kick();return this.public(job);
 }
 owned(id,owner){const job=this.jobs.get(id);if(!job)throw Error('proxy_job_not_found');if(job.owner!==owner)throw Error('proxy_job_owner_mismatch');return job}
 poll(id,owner){const job=this.owned(id,owner);job.seen=this.clock();return this.public(job)}
 kick(){if(this.scheduled||this.acquiring)return;this.scheduled=true;setImmediate(()=>{this.scheduled=false;this.pump().catch(()=>{})})}
 async pump(){
  if(this.acquiring)return;
  const now=this.clock(),queue=[...this.jobs.values()].filter(j=>j.state==='queued'&&!this.activeAccounts.has(j.nome));
  queue.sort((a,b)=>Number(primary(b))-Number(primary(a))||(priority(b)+(now-b.at)/1000)-(priority(a)+(now-a.at)/1000)||a.at-b.at);
  // One pending request per server must not pin every account to a busy
  // posting-only pool while the server has a Virtus visit ready to run.
  const preferred=queue.find(j=>j.id===this.nextAfterYield);
  const primaryQueue=queue.filter(primary);
  // Finish the actual opening barrier before spending another warm turn on
  // accounts that already completed startup. Granted chairs are untouched.
  const opening=primaryQueue.find(j=>j.purpose==='virtus'&&j.intent==='warm'&&this.openingPending(j.nome));
  const aged=(a,b)=>a.at-b.at||a.sequence-b.sequence;
  const heavyActive=[...this.jobs.values()].filter(j=>j.state==='granted'&&(j.purpose==='publish'||j.purpose==='provision'||j.purpose==='virtus'&&['reply','human','warm'].includes(j.intent))).length;
  // A completed short visit resets the grant counter, but two long business
  // chairs may still be running. Do not refill the third chair with another
  // long job while an old inbox remains unvisited.
  const capacityVisit=heavyActive>=2?queue.filter(j=>j.purpose==='virtus'&&(opening?j.intent==='warm'&&this.openingPending(j.nome):!['reply','human'].includes(j.intent))&&now-j.at>=this.fairWaitMs).sort(aged)[0]:null;
  // The CT's cold-visit protection cannot see work still waiting in this Index.
  // After two priority grants, let one overdue visit/opening/post reach the CT.
  // Human actions, finite cadastro and final collection keep their precedence.
  const protectedJob=capacityVisit||(this.priorityGrants>=this.priorityBurst?queue.filter(j=>(opening?j.purpose==='virtus'&&j.intent==='warm'&&this.openingPending(j.nome):j.purpose==='publish'||j.purpose==='virtus'&&!['reply','human'].includes(j.intent))&&now-j.at>=this.fairWaitMs).sort(aged)[0]:null);
  const reply=queue.find(j=>j.purpose==='virtus'&&j.intent==='reply');
  // Repairs are finite priority work, but a stream of new repairs must not
  // indefinitely postpone customer replies. Protected cold visits do not
  // reset this separate burst, otherwise repair/visit cycles starve replies.
  const repair=(!reply||this.repairGrants<this.priorityBurst)?primaryQueue.find(j=>j.purpose==='virtus'&&j.intent==='warm'&&!this.openingPending(j.nome)&&now-j.at<this.fairWaitMs):null;
  const job=queue.find(j=>j.intent==='human')||queue.find(j=>j.purpose==='provision')||queue.find(j=>j.urgent)||protectedJob||repair||reply||opening||(preferred&&(!primaryQueue.length||primary(preferred))?preferred:null)||primaryQueue[0]||queue[0];if(!job)return;
  job.protectedTurn=job===protectedJob;
  job.repairPriority=job===repair;
  if(job.protectedTurn)this.event('overdue_admission',job,{waitMs:now-job.at,priorityGrants:this.priorityGrants});
  this.nextAfterYield=null;
  if(!job.alive()||now-job.seen>90000){job.state='canceled';job.ended=now;this.event('canceled',job,{reason:'worker_unavailable'});this.kick();return}
  this.acquiring=job;job.state='acquiring';job.acquireStartedAt=this.clock();job.progressAt=this.clock();job.waitState='requesting';this.event('requesting',job);
  try{
   const handle=await this.acquire({nome:job.nome,purpose:job.purpose,batchSize:job.batchSize,intent:job.intent,hotUntil:job.hotUntil,messageIsolation:job.messageIsolation,observationRecovery:job.observationRecovery,authenticationRecovery:job.authenticationRecovery,signal:job.abort.signal,isReady:async()=>{job.progressAt=this.clock();return job.alive()&&!job.abort.signal.aborted&&await job.ready(job.id)},onWait:status=>{job.progressAt=this.clock();const state=String(status?.state||'waiting');if(job.waitState!==state){job.waitState=state;this.event('waiting',job,{state,reason:String(status?.reason||'').slice(0,160)})}}});
   job.handle=handle;
   this.activeAccounts.add(job.nome);
   if(job.abort.signal.aborted||!job.alive()){job.state='releasing';await handle.close();return}
   job.state='granted';job.seen=this.clock();this.activeAccounts.add(job.nome);
   this.priorityGrants=!job.protectedTurn&&(job.purpose==='provision'||['human','reply','warm'].includes(job.intent))?Math.min(this.priorityBurst,this.priorityGrants+1):0;
   if(job.purpose==='virtus'&&job.intent==='warm')this.repairGrants=Math.min(this.priorityBurst,this.repairGrants+1);
   else if(job.purpose==='virtus'&&job.intent==='reply')this.repairGrants=0;
   this.event('granted',job,{waitMs:this.clock()-job.at});
  }catch(error){if(job.requeueAfterYield&&!job.handle&&job.state!=='canceled'&&job.alive()){job.requeueAfterYield=false;job.abort=new AbortController();job.error=null;job.state='queued';return}job.error=String(error.message||error);job.state=job.handle?'releasing':job.abort.signal.aborted?'canceled':'failed';if(!job.handle)job.ended=this.clock();this.event('failed',job,{error:job.error})}
  finally{this.acquiring=null;this.kick()}
 }
 async command(id,owner,action,stage){
  const job=this.owned(id,owner);job.seen=this.clock();
  if(action==='cancel')job.requeueAfterYield=false;
  if(action==='status'){const snapshot=job.handle?.snapshot()||{};return {ok:true,state:job.state,snapshot:{...snapshot,healthy:job.state==='granted'&&snapshot.healthy===true},operationId:job.handle?.operationId}}
  if(action==='cancel'&&!job.handle){job.abort.abort(Error('proxy_job_canceled'));job.state='canceled';job.ended=this.clock();this.kick();return {ok:true,state:'canceled'}}
  if(!job.handle)throw Error('proxy_job_not_granted');
  if(action==='reconcile'){const closed=job.state==='closed'||await job.handle.reconcileClosed();if(closed)this.closed(job);return {ok:true,closed,state:job.state}}
  const execute=async()=>{
   if(action==='start'){if(job.state!=='granted')throw Error('proxy_job_not_granted');this.event('started',job);return {ok:true}}
   if(action==='effect'){if(job.state!=='granted')throw Error('proxy_job_not_granted');await job.handle.possibleSideEffect(stage);this.event('effect',job,{stage:stage||null});return {ok:true,snapshot:job.handle.snapshot()}}
   if(action==='confirm'){if(job.state!=='granted')throw Error('proxy_job_not_granted');await job.handle.confirm(stage);this.event('confirmed',job,{stage:stage||null});return {ok:true,snapshot:job.handle.snapshot()}}
   if(action==='close'||action==='cancel'){
    if(job.state==='closed')return {ok:true,state:'closed'};
    job.state='releasing';job.closing=true;this.event('release_requested',job);
    try{await job.handle.close()}finally{job.closing=false}
    if(job.handle.snapshot().phase==='closed')this.closed(job);
    this.kick();return {ok:true,state:job.state,releaseAccepted:true};
   }
   throw Error('invalid_proxy_job_action');
  };
  const task=job.tail.catch(()=>{}).then(execute);job.tail=task.catch(()=>{});return task;
 }
 closed(job){if(job.requeueAfterYield&&job.alive()){this.activeAccounts.delete(job.nome);job.requeueAfterYield=false;job.handle=null;job.abort=new AbortController();job.error=null;job.state='queued';this.kick();return}job.state='closed';job.ended=this.clock();this.activeAccounts.delete(job.nome);this.event('closed',job);this.kick()}
 prune(){
  const now=this.clock();for(const [id,j]of this.jobs)if(j.ended&&now-j.ended>600000)this.jobs.delete(id);
  // Completion history must not consume the work queue's whole capacity.
  if(this.jobs.size>=this.limit){const ended=[...this.jobs.values()].filter(j=>j.ended).sort((a,b)=>a.ended-b.ended);for(const job of ended){if(this.jobs.size<Math.max(1,this.limit-128))break;this.jobs.delete(job.id)}}
 }
 async sweep(){
  const pending=this.acquiring;
  const registration=[...this.jobs.values()].find(j=>j.state==='queued'&&j.purpose==='provision'&&!this.activeAccounts.has(j.nome)&&j.alive()&&this.clock()-j.seen<=90000);
  if(registration&&pending?.state==='acquiring'&&!pending.handle&&!pending.abort.signal.aborted&&pending.waitState==='queued'&&pending.intent!=='human'&&pending.purpose!=='provision'){
   this.nextAfterYield=registration.id;pending.requeueAfterYield=true;this.event('cadastro_priority_yield',pending,{forJob:registration.id});pending.abort.abort(Error('proxy_cadastro_priority_yield'));
  }
  const primaryReady=[...this.jobs.values()].filter(j=>j.state==='queued'&&primary(j)&&!this.activeAccounts.has(j.nome)&&j.alive()&&this.clock()-j.seen<=90000).sort((a,b)=>Number(b.urgent)-Number(a.urgent)||priority(b)-priority(a)||a.at-b.at)[0];
  // Only an ungranted request may yield. A secondary job must not occupy the
  // server's sole CT request while primary work is ready on another account.
  if(primaryReady&&pending?.state==='acquiring'&&!primary(pending)&&!pending.handle&&!pending.abort.signal.aborted&&pending.waitState==='queued'){
   this.nextAfterYield=primaryReady.id;pending.requeueAfterYield=true;this.event('primary_priority_yield',pending,{forJob:primaryReady.id});pending.abort.abort(Error('proxy_primary_priority_yield'));
  }
  const reply=[...this.jobs.values()].filter(j=>j.state==='queued'&&j.purpose==='virtus'&&j.intent==='reply'&&!this.activeAccounts.has(j.nome)&&j.alive()&&this.clock()-j.seen<=90000).sort((a,b)=>Number(b.urgent)-Number(a.urgent)||a.at-b.at)[0];
  if(reply&&pending?.state==='acquiring'&&!pending.protectedTurn&&!pending.repairPriority&&!pending.handle&&!pending.abort.signal.aborted&&pending.waitState==='queued'&&!pending.urgent&&pending.intent!=='human'&&pending.purpose!=='provision'&&!(pending.purpose==='virtus'&&pending.intent==='reply')&&(pending.purpose!=='publish'||(pending.queuedYields||0)<1)){
   this.nextAfterYield=reply.id;pending.requeueAfterYield=true;if(['publish','provision'].includes(pending.purpose))pending.queuedYields=(pending.queuedYields||0)+1;this.event('reply_priority_yield',pending,{forJob:reply.id});pending.abort.abort(Error('proxy_reply_priority_yield'));
  }
  if(pending?.state==='acquiring'&&!pending.protectedTurn&&!pending.handle&&!pending.abort.signal.aborted&&pending.waitState==='queued'&&pending.purpose==='publish'&&pending.intent!=='human'&&!pending.urgent&&(pending.queuedYields||0)<1&&this.clock()-pending.acquireStartedAt>=this.queuedYieldMs){
   const ready=[...this.jobs.values()].filter(j=>j.state==='queued'&&j.purpose==='virtus'&&!this.activeAccounts.has(j.nome)&&j.alive()&&this.clock()-j.seen<=90000).sort((a,b)=>priority(b)-priority(a)||a.at-b.at)[0];
   if(ready){this.nextAfterYield=ready.id;pending.requeueAfterYield=true;pending.queuedYields=(pending.queuedYields||0)+1;this.event('queued_yield',pending,{forJob:ready.id,waitedMs:this.clock()-pending.acquireStartedAt});pending.abort.abort(Error('proxy_queued_work_yield'));}
  }
  // Check admission before any awaited release/reconciliation. One slow
  // closure must not disable the acquisition watchdog for the whole server.
  if(pending?.state==='acquiring'&&!pending.abort.signal.aborted&&this.clock()-pending.progressAt>this.stallMs){pending.requeueAfterYield=true;pending.at=this.clock();this.event('acquisition_stalled',pending,{state:pending.waitState,silentMs:this.clock()-pending.progressAt});pending.abort.abort(Error('proxy_acquisition_stalled'));}
  if(this.sweeping)return;this.sweeping=true;
  try{for(const job of this.jobs.values()){
   if(['queued','acquiring'].includes(job.state)&&(!job.alive()||this.clock()-job.seen>90000)){job.abort.abort(Error('proxy_worker_unavailable'));job.state='canceled';job.ended=this.clock();}
   if(job.state==='granted'&&(!job.alive()||this.clock()-job.seen>90000||job.handle.snapshot().healthy===false)){await this.command(job.id,job.owner,'close').catch(e=>{job.error=e.message});}
   if(job.state==='releasing'&&!job.closing)try{
    // A lost release can fail again after CT already closed this exact operation.
    // Closure proof must be checked before retrying a request that can keep failing.
    if(await job.handle.reconcileClosed()){this.closed(job);continue;}
    if(!['closed','release_requested'].includes(job.handle.snapshot().phase)&&job.handle.retryRelease)await job.handle.retryRelease();
    if(await job.handle.reconcileClosed())this.closed(job);
   }catch(error){job.error=String(error.message||error)}
  }this.prune();this.kick()}finally{this.sweeping=false}
 }
 snapshot(){const jobs=[...this.jobs.values()];return {owner:'index',schedulingPolicy:'cadastro-first-fair-v5',fairness:{waitMs:this.fairWaitMs,priorityBurst:this.priorityBurst,priorityGrants:this.priorityGrants},pendingCt:this.acquiring?1:0,acquiringTicket:this.acquiring?.id||null,activeAccounts:[...this.activeAccounts],queued:jobs.filter(j=>j.state==='queued').length,active:jobs.filter(j=>j.state==='granted').length,releasing:jobs.filter(j=>j.state==='releasing').length,jobs:jobs.filter(j=>!j.ended||j===this.acquiring).map(j=>({ticket:j.id,nome:j.nome,purpose:j.purpose,intent:j.intent,state:j.state,hasHandle:!!j.handle,closing:!!j.closing,aborted:j.abort.signal.aborted,error:j.error||null,protectedTurn:j.protectedTurn===true,requeueAfterYield:!!j.requeueAfterYield,workerSeenAgeMs:this.clock()-j.seen,waitMs:this.clock()-j.at,waitState:j.waitState||null,silentMs:j===this.acquiring?this.clock()-j.progressAt:null}))}}
}
let singleton;
function instance(){if(!singleton){singleton=new Coordinator({audit:row=>require('../provisionAudit').append(row),openingPending:require('./openingAdmission').reader()});const timer=setInterval(()=>singleton.sweep().catch(()=>{}),5000);timer.unref()}return singleton}
module.exports={Coordinator,instance,priority};
