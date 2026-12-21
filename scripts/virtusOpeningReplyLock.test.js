'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'virtusDelta.js'),'utf8'),start=source.indexOf('function createSerialQueue(opts)'),end=source.indexOf('\nasync function loadCookies(',start);
const create=vm.runInNewContext('('+source.slice(start,end)+')',{Date,Promise,Error});
const a=source.indexOf("  const enqueue=(fn,intent='observe',options={})=>"),b=source.indexOf('\n',a);
const wrap=vm.runInNewContext('(serialQueue,proxySession)=>{'+source.slice(a,b)+';return enqueue}',{});
const tick=()=>new Promise(setImmediate);
test('an opening barrier returns a retryable reply and releases the profile lock needed to finish opening',async()=>{
 const lock=require('./profileActionLock').createProfileActionLock(),q=create({isBlocked:()=>true});let actions=0,opened=false;
 const enqueue=wrap(q,{turn:{cancelWaitingObservation(){}},run:async()=>{actions++;assert.fail('reply cannot acquire a chair during opening')}});
 const reply=lock.run('account',()=>enqueue(()=>assert.fail('cannot touch DOM'),'reply'));
 const opening=lock.run('account',async()=>{opened=true});
 assert.equal((await reply).error,'delta_runtime_not_ready');await opening;
 assert.equal(opened,true);assert.equal(actions,0);assert.equal(q.getDepth(),0);assert.equal(lock.pendingCount(),0);
});
test('opening that starts after enqueue defers only the pending reply and does not interrupt a running action',async()=>{
 let blocked=false,release,ordinary=false;const q=create({isBlocked:()=>blocked});
 const active=q(()=>new Promise(resolve=>release=resolve));await tick();
 const enqueue=wrap(q,{turn:{cancelWaitingObservation(){}},run:()=>assert.fail('pending reply must not run')});
 const reply=enqueue(()=>assert.fail('no DOM'),'reply'),normal=q(async()=>{ordinary=true});
 blocked=true;q.wake();assert.equal((await reply).reason,'host_opening_batch');assert.equal(q.isRunning(),true);assert.equal(ordinary,false);
 release();await active;await tick();assert.equal(ordinary,false);blocked=false;q.wake();await normal;assert.equal(ordinary,true);
});
test('ordinary replies run after opening and final read keeps its existing priority bypass',async()=>{
 let blocked=true;const q=create({isBlocked:()=>blocked}),calls=[];
 const enqueue=wrap(q,{turn:{cancelWaitingObservation(){}},run:async(intent,fn)=>{calls.push(intent);return fn()}});
 assert.equal((await enqueue(()=>({ok:true}),'reply')).ok,false);
 assert.equal((await enqueue(()=>({ok:true}),'reply',{priority:true,readOnly:true})).ok,true);
 blocked=false;assert.equal((await enqueue(()=>({ok:true}),'reply')).ok,true);assert.deepEqual(calls,['reply','reply']);
});
test('worker opening guards reject before acquiring the profile lock and before resolving a runtime',async()=>{
 const worker=fs.readFileSync(path.join(__dirname,'worker.js'),'utf8'),a=worker.indexOf("  async ['delta-reply-task']"),b=worker.indexOf('      const n = String(nome',a);
 const prefix=worker.slice(a,b)+'return {ok:true};}));}';
 for(const heldAt of ['before','inside']){
  let holds=0,locks=0;
  const handler=vm.runInNewContext('({'+prefix+'})',{controllers:new Map(),manifestStore:{read:async()=>({})},accountHost:{workPending:()=>false},Date,wakeDirectForTask:async()=>{},require:id=>id==='./accountDirectSession'?{enabled:()=>false}:id==='./accountNetworkRest'?{until:()=>0}:id==='./deltaFinalCollectState'?{blocked:()=>false,issuedAt:()=>0}:id==='./virtusReplyCadence'?{eligibility:()=>({ready:true})}:{holds:()=>++holds===(heldAt==='before'?1:2)},String,__deltaAwaitHostBootReady:async()=>({ready:true}),admitDeltaReply:(_n,fn)=>fn(),priorityProfileAction:async(_n,_intent,fn)=>{locks++;return fn()}});
  const result=await handler['delta-reply-task']({nome:'a',thread_key:'t',texto_resposta:'test'});assert.equal(result.reason,'host_opening_batch');assert.equal(locks,heldAt==='before'?0:1);
 }
});
