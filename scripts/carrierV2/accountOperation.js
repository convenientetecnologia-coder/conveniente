'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{OperationClient}=require('./client'),clock=require('./clock');
const ROOT=path.join(__dirname,'..','..','dados','carrier_v2_operations'),CONFIG=path.join(__dirname,'..','..','dados','carrier_v2_private','config.json');
let provisionedConfig=null;
function readConfig(){if(provisionedConfig)return provisionedConfig;if(!fs.existsSync(CONFIG))return null;const c=JSON.parse(fs.readFileSync(CONFIG,'utf8'));return c.enabled===true?c:null}
async function ensureConfig(){provisionedConfig=null;provisionedConfig=await require('./bootstrapClient').read();return provisionedConfig}
function location(nome,type){return path.join(ROOT,crypto.createHash('sha256').update(nome+'\0'+type).digest('hex')+'.json')}
function write(file,row){const tmp=file+'.'+process.pid+'.tmp';let fd;try{fd=fs.openSync(tmp,'wx',0o600);fs.writeFileSync(fd,JSON.stringify(row));fs.fsyncSync(fd);fs.closeSync(fd);fd=null;fs.renameSync(tmp,file)}finally{if(fd!==null&&fd!==undefined)fs.closeSync(fd);if(fs.existsSync(tmp))fs.unlinkSync(tmp)}}
const locks=new Set();
const waiting=new Map();
function lock(file){const f=file+'.lock';if(locks.has(f))throw Error('cp2_account_operation_busy');for(let n=0;n<2;n++){try{const fd=fs.openSync(f,'wx',0o600);fs.writeFileSync(fd,JSON.stringify({pid:process.pid}));fs.fsyncSync(fd);fs.closeSync(fd);locks.add(f);return ()=>{locks.delete(f);fs.unlinkSync(f)}}catch(e){if(e.code!=='EEXIST')throw e;let old;try{old=JSON.parse(fs.readFileSync(f,'utf8'))}catch{throw Error('cp2_operation_lock_corrupt')}if(require('./retiredIndexLock').retired(file,old.pid)){fs.unlinkSync(f);continue}let absent=false,probeError=null;try{process.kill(old.pid,0)}catch(error){absent=error.code==='ESRCH';probeError=error}if(!absent){const evidence=require('../processOwnershipEvidence').inspect(old.pid,{notAfter:fs.statSync(f).mtimeMs});absent=evidence.stale===true;if(absent)try{require('../provisionAudit').append({ts:Date.now(),event:'proxy_retired_pid_lock',pid:old.pid,evidence})}catch{}}if(absent){const current=JSON.parse(fs.readFileSync(f,'utf8'));if(current.pid!==old.pid)throw Error('cp2_operation_lock_changed');fs.unlinkSync(f);continue}if(probeError)throw Error('cp2_operation_owner_unreachable');throw Error('cp2_account_operation_busy')}}throw Error('cp2_account_operation_busy')}
async function beginOnce({nome,purpose,intent='observe',hotUntil=0,batchSize,observationRecovery=false,messageIsolation=false,authenticationRecovery=false,signal,isReady=async()=>true,onWait=()=>{},config=readConfig(),Client=OperationClient,root=ROOT,Ledger=null}){
 if(!config)throw Error('cp2_not_enabled');const type={publish:'publish',renew:'renew',id:'identity',virtus:'virtus',provision:'provision'}[purpose];if(!type)throw Error('cp2_flow_not_supported');
 fs.mkdirSync(root,{recursive:true});const journalType=type==='virtus'?'virtus_'+(intent==='reply'?'reply':intent==='human'?'human':'observe'):type;const file=root===ROOT?location(nome,journalType):path.join(root,crypto.createHash('sha256').update(nome+'\0'+journalType).digest('hex')+'.json'),unlock=lock(file);let row,client,op,closed=false;
 const routeHealth=()=>({flowErrors:op?.flowErrors||0,lastFlowError:op?.lastFlowError||null,transportError:op?.transportError||null,heartbeatError:op?.heartbeatError?String(op.heartbeatError.message||op.heartbeatError).slice(0,160):null,heartbeatRecovery:op?.heartbeatRecovery||null});
 const persist=()=>{if(op)row.routeHealth=routeHealth();write(file,row)};
 try{
  if(batchSize!==undefined){if(type!=='publish'||!Number.isSafeInteger(batchSize)||batchSize<1||batchSize>20)throw Error('cp2_batch_invalid');const cap=await new Client(config).capabilities(signal);require('../robeBatchPolicy').assertProxyCapability(cap.publishBatches,batchSize);}
  if(type==='virtus'||type==='provision')onWait({state:'checking_capabilities'});
  if(type==='virtus'){const probe=new Client(config);const cap=await probe.capabilities(signal);if(cap.virtusTurns!==true)throw Error('virtus_executor_upgrade_required');if(cap.rotation?.version!==1)throw Error('virtus_rotation_upgrade_required');}
  if(type==='provision'&&(await new Client(config).capabilities(signal)).accountProvision!==true)throw Error('cadastro_proxy_executor_upgrade_required');
  const old=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):null;
  const businessAttempt=['publish','renew','identity'].includes(type);
  if(old?.phase==='release_requested'&&!(businessAttempt&&old.sent&&old.result!=='confirmed')){
   const previous=new Client({...config,edgeGeneration:old.edgeGeneration});
   for(;;){
    signal?.throwIfAborted();
    const status=await require('./operationStatus').read(previous,old,signal);
    if(['released','canceled','expired','unknown','failed'].includes(status.state)){old.phase='closed';write(file,old);break;}
    onWait({state:'waiting_previous_release',operationId:old.operationId});
    if(previous.wait)await previous.wait(3000,signal);else await new Promise(resolve=>setTimeout(resolve,3000));
   }
  }
  if(observationRecovery&&(type!=='virtus'||!['warm','observe','engaged','reply'].includes(intent)))throw Error('cp2_observation_recovery_scope_invalid');
  if(old?.sent&&old.result!=='confirmed'){
   if(businessAttempt){
    // closed is persisted only after a release receipt or exact closure proof.
    // It remains sufficient when the authority later compacts old history.
    if(old.phase!=='closed'){
     const previous=new Client({...config,edgeGeneration:old.edgeGeneration});
     const status=await require('./operationStatus').read(previous,old,signal);
     await require('./businessAttemptRecovery').reconcile({client:previous,old,status,signal,onWait});
     old.phase='closed';write(file,old);
    }
   }else{
   const isolatedVirtus=type==='virtus'&&messageIsolation===true;
   const authenticationRetry=type==='provision'&&authenticationRecovery===true;
   const durableBarrier=type==='virtus'&&!isolatedVirtus?(Ledger||require('../virtusDeliveryLedger')).accountBlocked(nome):false;
   const messageIsolatedReply=type==='virtus'&&intent==='reply'&&durableBarrier;
   if(!isolatedVirtus&&!authenticationRetry&&((!observationRecovery&&!messageIsolatedReply)||old.phase!=='closed'||!durableBarrier))throw Error('cp2_unknown_requires_review:'+old.operationId);
   const previous=new Client({...config,edgeGeneration:old.edgeGeneration});let terminal=await require('./operationStatus').read(previous,old,signal);
   if(authenticationRetry)terminal=await require('./authenticationTransportRecovery').reconcile({client:previous,old,status:terminal,signal});
   if(!['released','canceled','expired','unknown','failed'].includes(terminal.state))throw Error('cp2_uncertain_transport_not_closed');
   }
  }
  let resumeUnaccepted=false;
  if(old&&old.phase!=='closed'){
   const previous=new Client({...config,edgeGeneration:old.edgeGeneration});
   let status;
   try{status=await require('./operationStatus').read(previous,old,signal)}catch(error){
    // Admission may never have reached the authority during maintenance.
    // Reuse the same ID and edge generation so a delayed enqueue is idempotent.
    if(error.message!=='operation_not_found'||old.phase!=='queued'||old.sent!==false||old.result!=='not_started'||old.lease)throw error;
    resumeUnaccepted=true;
   }
   if(status&&!['released','canceled','expired','unknown','failed'].includes(status.state)){
    const result=await previous.controlRequest('/'+old.operationId+(status.state==='queued'?'/cancel-queued':'/cancel'),status.state==='queued'?{expectedState:'queued'}:{leaseId:status.leaseId,leaseGeneration:status.leaseGeneration,carrierGeneration:status.carrierGeneration,businessResult:old.result==='confirmed'?'confirmed':'not_started'},signal);
    if(!['released','canceled','expired'].includes(result.state))throw Error('cp2_previous_operation_not_closed');
   }
   // Preserve every prior journal before starting another operation.
  }
  if(old&&!resumeUnaccepted){
    if(type==='virtus'&&old.phase==='closed'&&(!old.sent||old.result==='confirmed')){
      const archive=file+'.completed.json';let history;try{history=JSON.parse(fs.readFileSync(archive,'utf8'))}catch{history={count:0,last:[]}}
      write(archive,{count:(history.count||0)+1,last:[...(history.last||[]),{operationId:old.operationId,at:old.at,sent:old.sent,result:old.result}].slice(-32)});
    }else{const archive=file+'.'+old.operationId+'.history';if(!fs.existsSync(archive))fs.copyFileSync(file,archive,fs.constants.COPYFILE_EXCL);else if(!fs.readFileSync(file).equals(fs.readFileSync(archive)))throw Error('cp2_history_conflict')}
  }
  row=resumeUnaccepted?old:{version:1,nome,type,operationSequence:Math.max(old?.operationSequence||0,old?.sequenceFloor||0)+1,...(type==='virtus'?{intent}:{}),operationId:crypto.randomUUID(),edgeGeneration:crypto.randomUUID(),phase:'queued',sent:false,result:'not_started',...(batchSize===undefined?{}:{batchSize}),at:Date.now()};persist();client=new Client({...config,edgeGeneration:row.edgeGeneration,releaseReceipt:true});
  const started=Date.now();
  const acquire=resume=>client.acquire({operationId:row.operationId,accountId:nome,type,...(row.batchSize===undefined?{}:{batchSize:row.batchSize}),operationSequence:row.operationSequence,...(type==='virtus'?{intent,serverAccountCount:rotationAccountCount(nome),hotUntil}:{}),eligiblePhoneIds:config.eligiblePhoneIds,signal,isReady:async()=>{await resume();return isReady()},onWait:status=>{row.phase='queued';persist();waiting.set(nome,{type,intent,operationId:row.operationId,since:started,state:status.state});onWait(status)}});
  try{op=type==='virtus'?await acquire(async()=>{}):await require('../robeQueue').withoutActiveSlot(acquire)}finally{if(type!=='virtus')clock.addWait(Date.now()-started);waiting.delete(nome)}

  row.phase='active';row.lease={leaseId:op.status.leaseId,leaseGeneration:op.status.leaseGeneration,carrierGeneration:op.status.carrierGeneration};persist();
  onWait({state:'opening_route'});
  const route=await client.openRoute(op,{heartbeatMs:config.heartbeatMs});
  return {
   operationId:row.operationId,hop:{host:'127.0.0.1',port:route.port,user:'',pass:''},
   async possibleSideEffect(stage){if(observationRecovery)throw Error("cp2_readonly_effect_refused");if(row.sent&&!stage)return;if(op.heartbeatError||op.transportError)throw Error('cp2_transport_not_healthy');if(stage&&!require('./operationStages').begin(row,stage))return;row.sent=true;row.result='unknown';persist();await client.possibleSideEffect(op)},
   confirm(stage){if(stage&&row.type!=='publish')stage=undefined;require('./operationStages').confirm(row,Date.now(),stage);op.result=row.result;persist()},
   async close(){if(closed)return;closed=true;try{const receipt=await client.release(op,row.result);row.phase=receipt?.releaseAccepted===true?'release_requested':'closed';persist()}finally{unlock()}},
   async retryRelease(){const receipt=await client.release(op,row.result);row.phase=receipt?.releaseAccepted===true?'release_requested':'closed';persist();return receipt},
   async reconcileClosed(){
    // Read the authoritative closure of this exact operation. Never repeat a
    // browser action or infer delivery from a disconnected socket.
    const terminal=await require('./operationStatus').read(client,row);
    if(!['released','canceled','expired','unknown','failed'].includes(terminal.state))return false;
    row.phase='closed';persist();return true;
   },
   snapshot(){return {operationId:row.operationId,type:row.type,batchSize:row.batchSize,phase:row.phase,sent:row.sent,result:row.result,stages:row.stageResults||null,routeHealth:routeHealth(),healthy:!op.heartbeatError&&!op.transportError&&(!op.status.ack?.absoluteDeadline||Date.now()<op.status.ack.absoluteDeadline*1000),reconciliationOnly:observationRecovery===true,absoluteDeadline:op.status.ack?.absoluteDeadline||null,rotation:op.status.rotation||null}}
  };
 }catch(error){if(error.message==='operation_sequence_retired'&&row&&row.sent===false&&!op){try{await require('./operationStatus').retired(client,row,signal);row.phase='closed';persist();error=Error('cp2_sequence_rebased')}catch(recoveryError){error=recoveryError}}if(op)try{await client.release(op,row?.result||'not_started')}catch{}unlock();throw error}
}
async function begin(options){
 if(require('../workerIpc').isChild()&&!options._indexOwned){
  const started=Date.now();
  const request=()=>require('./indexClient').begin({...options,onWait:status=>{waiting.set(options.nome,{type:options.purpose,intent:options.intent,since:started,...status});options.onWait?.(status)}});
  try{return options.purpose==='virtus'?await request():await require('../robeQueue').withoutActiveSlot(request)}finally{if(options.purpose!=='virtus')clock.addWait(Date.now()-started);waiting.delete(options.nome)}
 }
 for(;;){
  if(options.signal?.aborted)throw options.signal.reason||Error('operation_canceled');
  try{return await beginOnce(options)}catch(error){
   // An offer may expire while another local account owns the worker slot.
   // No action was activated/sent in these cases: reconcile old admission,
   // then request another offer rather than flagging an account error.
   if(!['offer_not_ready','cp2_terminal:expired','cp2_terminal:canceled','cp2_sequence_rebased'].includes(error.message)||options.signal?.aborted)throw error;
   options.onWait?.({state:'waiting_authority',reason:'offer_expired_before_activation'});
  }
 }
}
function rotationAccountCount(nome){
 try{const desired=JSON.parse(fs.readFileSync(path.join(__dirname,'../../dados/desired.json'),'utf8'));return Math.max(1,Object.values(desired.perfis||{}).filter(p=>p?.active===true&&!p?.humanHold).length)}catch{return 1}
}
async function reconcileExisting({nome,purpose,intent='observe',operationId,release=false,root=ROOT,Client=OperationClient,config=readConfig()}){
 config=config||await ensureConfig();if(!config)throw Error('cp2_not_enabled');
 const type={publish:'publish',renew:'renew',id:'identity',virtus:'virtus',provision:'provision'}[purpose];if(!type)throw Error('cp2_flow_not_supported');
 const stream=type==='virtus'?'virtus_'+(intent==='reply'?'reply':intent==='human'?'human':'observe'):type,file=root===ROOT?location(nome,stream):path.join(root,crypto.createHash('sha256').update(nome+'\0'+stream).digest('hex')+'.json'),row=JSON.parse(fs.readFileSync(file,'utf8'));
 if(row.operationId!==operationId)throw Error('proxy_reconciliation_identity_mismatch');
 const client=new Client({...config,edgeGeneration:row.edgeGeneration,releaseReceipt:true});
 let status=await require('./operationStatus').read(client,row);
 if(release&&!['released','canceled','expired','unknown','failed'].includes(status.state)){
  status=await client.request('/'+operationId+(status.state==='queued'?'/cancel-queued':'/release'),status.state==='queued'?{expectedState:'queued'}:{leaseId:status.leaseId,leaseGeneration:status.leaseGeneration,carrierGeneration:status.carrierGeneration,businessResult:row.result});
  if(status.releaseAccepted){row.phase='release_requested';write(file,row)}
 }
 const closed=['released','canceled','expired','unknown','failed'].includes(status.state);if(closed){row.phase='closed';write(file,row)}return {ok:true,closed,state:status.state,releaseAccepted:status.releaseAccepted===true};
}
module.exports={readConfig,ensureConfig,begin,reconcileExisting,getWaiting:nome=>waiting.get(nome)||null};
