'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const worker=fs.readFileSync(require.resolve('./worker'),'utf8');
test('unknown inbox yields for verification without inventing a 45-minute customer conversation',()=>{
 const a=worker.indexOf('    if(res?.pausedForVirtus===true){'),b=worker.indexOf('    if (String(res?.reason',a);
 for(const known of [false,true]){
  let promoted=0,wakes=0,armed;
  const run=vm.runInNewContext('(function(res){'+worker.slice(a,b)+'})',{
   nome:'account',Date:{now:()=>100000},directVirtusScheduler:{interaction:()=>promoted++,resumeSoon:()=>wakes++,snapshot:()=>({hotUntil:4000000})},
   robeArmNext:(_n,at,reason)=>{armed={at,reason}},provisionAudit:{append(){}}});
  run({pausedForVirtus:true,handoffReason:known?'customer_message_pending':'inbox_probe_unconfirmed'});
  assert.equal(promoted,known?1:0);assert.equal(wakes,known?0:1);assert.equal(armed.at,known?4000000:220000);
 }
});
test('real reply-command prelude defers before acquiring an account action or waiting on its UI queue',async()=>{
 const a=worker.indexOf("  async ['delta-reply-task']("),b=worker.indexOf('    return admitDeltaReply(',a);
 let interactions=0;
 const object=vm.runInNewContext('({'+worker.slice(a,b)+"throw Error('unexpected_UI_queue');}})",{
  controllers:new Map(),String,__deltaAwaitHostBootReady:async()=>({ready:true}),
  require:name=>name==='./deltaFinalCollectState'?{blocked:()=>false,issuedAt:()=>1}:name==='./proxyOpenBatch'?{holds:()=>false}:
    {eligibility:()=>({ready:false,retryAt:900000,detectedAt:100000})},
  directVirtusScheduler:{interaction:()=>{interactions++}},wakeDirectForTask:()=>assert.fail('must not reserve or wake from inside a serial action')
 });
 const result=await object['delta-reply-task']({nome:'account',thread_key:'thread',texto_resposta:'fixture'});
 assert.equal(result.status,'virtus_reaction_pending');assert.equal(result.retryAt,900000);assert.equal(interactions,1);
});
test('real worker admission keeps all Robe resumes outside the hot customer window',async()=>{
 const a=worker.indexOf('async function robeAdmitRhythm('),b=worker.indexOf('\nasync function robeSetAwaitingEnqueue',a);
 let hot=true,admissions=0;
 const run=vm.runInNewContext(worker.slice(a,b)+';robeAdmitRhythm',{readDesiredHumanHoldFlag:()=>false,
 directScheduleEnabled:()=>true,directVirtusScheduler:{hotActive:()=>hot,snapshot:()=>({hotUntil:12345})},
 require:()=>({admit:async()=>{admissions++;return{action:'post'}}}),getRuntimeServerConfig:()=>({robe:{}}),manifestStore:{},Date,
 provisionAudit:{append(){}}});
 const wait=await run('a');assert.equal(wait.action,'wait');assert.equal(wait.nextAt,12345);assert.equal(admissions,0);
 hot=false;assert.equal((await run('a')).action,'post');assert.equal(admissions,1);
});
test('real edge dispatch requeues a reaction deadline durably without burning retries or acknowledging a send',()=>{
 const source=fs.readFileSync(require.resolve('../index'),'utf8'),a=source.indexOf("    if(workerStatus==='virtus_reaction_pending'"),b=source.indexOf("    if(workerStatus==='canceled_final_collect'",a);
 const queued=[],rec={},now=100000;
 const run=vm.runInNewContext('(function(r){const workerStatus=r.status;'+source.slice(a,b)+'})',{
 Date:{now:()=>now},Number,rec,cmdId:'fixture',__edgeRequeueDeltaReplyRecordSync:(r,opts)=>queued.push({r,opts}),__edgeScheduleDeltaReplyPumpRetry(){}});
 run({status:'virtus_reaction_pending',retryAt:now+18*60000});
 assert.equal(queued.length,1);assert.equal(queued[0].r,rec);assert.equal(queued[0].opts.burnRetry,false);assert.equal(queued[0].opts.notBefore,now+18*60000);
 run({status:'virtus_reaction_pending',retryAt:now+21*60000});assert.equal(queued.length,1);
});
test('a failed durable reaction enqueue throws instead of silently discarding the reply',()=>{
 const source=fs.readFileSync(require.resolve('../index'),'utf8'),a=source.indexOf("    if(workerStatus==='virtus_reaction_pending'"),b=source.indexOf("    if(workerStatus==='canceled_final_collect'",a);
 const run=vm.runInNewContext('(function(r){const workerStatus=r.status;'+source.slice(a,b)+'})',{
 Date:{now:()=>100000},Number,rec:{},cmdId:'fixture',__edgeRequeueDeltaReplyRecordSync:()=>null,__edgeScheduleDeltaReplyPumpRetry(){}});
 assert.throws(()=>run({status:'virtus_reaction_pending',retryAt:200000}),/persistence_failed/);
});
test('form pacing credits real typing/readiness time and retains a hard watchdog reserve',async()=>{
 const source=fs.readFileSync(require.resolve('./robe'),'utf8'),a=source.indexOf('async function waitBeforeComposeAction('),b=source.indexOf('// PATCH MILITAR',a);
 let now=100000;const waits=[];
 const run=vm.runInNewContext(source.slice(a,b)+';waitBeforeComposeAction',{Date:{now:()=>now},Math,Number,Error,Object,stepLog:{appendJSONL(){}},
 require:name=>name==='./robeComposeReady'?{ensure:async()=>({ready:true})}:name==='./interactionBudget'?{timeout:(_p,n)=>n}:
 {wait:async(_p,n)=>{waits.push(n);now+=n}}});
 const plan={enabled:true,creditElapsed:true,startedAt:now,slots:{before_title:5000,before_price:5000,before_publish:5000}};
 await run(plan,'before_title',{page:{}});assert.equal(waits[0],5000);
 now+=100000;await run(plan,'before_price',{page:{}});await run(plan,'before_publish',{page:{}});
 assert.deepEqual(waits,[5000,0,0]);
});
