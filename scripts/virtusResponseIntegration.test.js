'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const worker=fs.readFileSync(require.resolve('./worker'),'utf8');
test('a passive batch signal records the persisted deadline without resuming partial balances or inventing a hot conversation',async()=>{
 const a=worker.indexOf('    if(res?.inboundDuringBatch===true){'),b=worker.indexOf('    if (String(res?.reason',a);
 assert.ok(a>=0&&b>a);
 const events=[];
 const run=vm.runInNewContext('(async function(res){'+worker.slice(a,b)+'})',{
  nome:'account',Date:{now:()=>100000},manifestStore:{read:async()=>({})},
  require:n=>{assert.equal(n,'./accountNetworkRest');return{until:()=>220000}},
  provisionAudit:{append:e=>events.push(e)}});
 await run({inboundDuringBatch:false});assert.equal(events.length,0);
 await run({inboundDuringBatch:true,roundId:'batch',discardedCount:3});
 assert.equal(events.length,1);assert.equal(events[0].notBefore,220000);assert.equal(events[0].discardedCount,3);
});
test('CT-ready reply prelude cancels the route and wakes the account without a reaction deadline',async()=>{
 const a=worker.indexOf("  async ['delta-reply-task']("),b=worker.indexOf('    return admitDeltaReply(',a);
 let canceled=0,wakes=0;
 const object=vm.runInNewContext('({'+worker.slice(a,b)+"return {ok:true};}})",{
  controllers:new Map([['account',{browser:{__ctVirtusNavigation:{cancel:()=>canceled++}}}]]),String,__deltaAwaitHostBootReady:async()=>({ready:true}),
  manifestStore:{read:async()=>({})},accountHost:{workPending:()=>false},
  require:name=>name==='./accountDirectSession'?{enabled:()=>false}:name==='./accountNetworkRest'?{until:()=>0}:name==='./deltaFinalCollectState'?{blocked:()=>false,issuedAt:()=>1}:name==='./proxyOpenBatch'?{holds:()=>false}:
    {eligibility:()=>assert.fail('ready reply must not be timed again')},
  wakeDirectForTask:async()=>wakes++
 });
 const result=await object['delta-reply-task']({nome:'account',thread_key:'thread',texto_resposta:'fixture'});
 assert.equal(result.ok,true);assert.equal(canceled,1);assert.equal(wakes,1);assert.equal(result.retryAt,undefined);
});

test('a ready CT reply waits for the active 5G batch or network rest instead of sending from the wrong transport',async()=>{
 const a=worker.indexOf("  async ['delta-reply-task']("),b=worker.indexOf('    controllers.get(String(nome',a);
 for(const [working,until]of [[true,0],[false,Date.now()+60000]]){
  const object=vm.runInNewContext('({'+worker.slice(a,b)+"return {ok:true};}})",{
   String,Date,manifestStore:{read:async()=>({})},controllers:new Map(),accountHost:{workPending:()=>working},
   require:n=>{if(n==='./accountDirectSession')return {enabled:()=>false};assert.equal(n,'./accountNetworkRest');return{until:()=>until}}});
  const result=await object['delta-reply-task']({nome:'account'});
  assert.equal(result.ok,false);assert.equal(result.error,'delta_runtime_not_ready');
 }
});
test('real worker admission keeps all Robe resumes outside the hot customer window',async()=>{
 const a=worker.indexOf('async function robeAdmitRhythm('),b=worker.indexOf('\nasync function robeSetAwaitingEnqueue',a);
 let hot=true,admissions=0;
 const run=vm.runInNewContext(worker.slice(a,b)+';robeAdmitRhythm',{readDesiredHumanHoldFlag:()=>false,
 directScheduleEnabled:()=>true,directVirtusScheduler:{hotActive:()=>hot,snapshot:()=>({hotUntil:12345})},
 require:n=>n==='./accountDirectSession'?{enabled:()=>false}:({admit:async()=>{admissions++;return{action:'post'}}}),getRuntimeServerConfig:()=>({robe:{}}),manifestStore:{},Date,
 provisionAudit:{append(){}}});
 const wait=await run('a');assert.equal(wait.action,'wait');assert.equal(wait.nextAt,12345);assert.equal(admissions,0);
 hot=false;assert.equal((await run('a')).action,'post');assert.equal(admissions,1);
});
test('Edge has no producer of reaction not_before deadlines after CT generated a reply',()=>{
 const source=fs.readFileSync(require.resolve('../index'),'utf8');
 assert.equal(source.includes("if(workerStatus==='virtus_reaction_pending'"),false);
 assert.equal(source.includes("reason:'virtus_reaction_pending'"),false);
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
