'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'virtusDelta.js'),'utf8'),start=source.indexOf('function createSerialQueue(opts)'),end=source.indexOf('\nasync function loadCookies(',start);
const create=vm.runInNewContext('('+source.slice(start,end)+')',{Date,Promise,Error});
const tick=()=>new Promise(setImmediate);

test('final read cancels an observation still waiting for admission before waiting behind it in the serial queue',async()=>{
 const {VirtusTurn}=require('./virtusTurn'),q=create(),events=[];
 const turn=new VirtusTurn({rail:{flip(){},trafficSnapshot:()=>({})},prove:async()=>{},acquire:async({intent,signal})=>{
  events.push('request:'+intent);
  if(intent==='observe')return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>{events.push('observation_canceled');reject(signal.reason)},{once:true}));
  return {operationId:'final-fixture',hop:{},snapshot:()=>({healthy:true}),close:async()=>events.push('released')};
 }});
 const a=source.indexOf("  const enqueue=(fn,intent='observe',options={})=>"),b=source.indexOf('\n',a);
 const enqueue=vm.runInNewContext('(serialQueue,proxySession)=>{'+source.slice(a,b)+';return enqueue}',{})(q,{turn,run:(...args)=>turn.run(...args)});
 const ordinary=enqueue(()=>assert.fail('waiting observation must not touch DOM'));await tick();await tick();
 const final=enqueue(async()=>{events.push('final_read');return{ok:true}},'reply',{priority:true,readOnly:true,propagateError:true});
 await final;await ordinary;
 assert.deepEqual(events,['request:observe','observation_canceled','request:reply','final_read','released']);
});
test('expired final read leaves the local queue immediately and cannot touch the browser later',async()=>{
 const q=create(),abort=new AbortController();let release,ran=false;const active=q(()=>new Promise(resolve=>release=resolve));await tick();
 const pending=q(async()=>{ran=true},{priority:true,propagateError:true,signal:abort.signal});abort.abort(Error('final_collect_deadline'));
 await assert.rejects(pending,/final_collect_deadline/);assert.equal(q.getDepth(),1);assert.equal(q.isRunning(),true);release();await active;await tick();assert.equal(ran,false);assert.equal(q.getDepth(),0);
});
test('final read can pass the opening barrier through the same lease owner; ordinary replies remain held',async()=>{
 let blocked=true;const q=create({isBlocked:()=>blocked}),a=source.indexOf("  const enqueue=(fn,intent='observe',options={})=>"),b=source.indexOf('\n',a),calls=[];
 const wrap=vm.runInNewContext('(serialQueue,proxySession)=>{'+source.slice(a,b)+';return enqueue}',{});
 const enqueue=wrap(q,{turn:{cancelWaitingObservation(){calls.push('cancel_waiting_observation')}},run:async(intent,fn,options)=>{calls.push('lease:'+intent);assert.equal(options.readOnly,true);return fn()}});
 let ordinary=false;const normal=q(async()=>{ordinary=true});
 const final=enqueue(async()=>{calls.push('read');return{ok:true}},'reply',{priority:true,readOnly:true,propagateError:true});await final;await tick();assert.equal(ordinary,false);assert.ok(calls.includes('lease:reply'));assert.ok(calls.includes('read'));
 blocked=false;q.wake();await normal;assert.equal(ordinary,true);
});
test('priority never interrupts an action already using the browser',async()=>{
 const q=create();let release,second=false;const first=q(()=>new Promise(resolve=>release=resolve));await tick();const next=q(async()=>{second=true},{priority:true,bypassBlocked:true});await tick();assert.equal(second,false);release();await first;await next;assert.equal(second,true);
});
test('an already expired signal cannot consume a queue slot',async()=>{const q=create(),abort=new AbortController();abort.abort(Error('expired'));await assert.rejects(q(()=>assert.fail('must not execute'),{signal:abort.signal}),/expired/);assert.equal(q.getDepth(),0)});

test('a runtime that finishes booting after the deadline cannot enqueue an expired final read',async()=>{
 const worker=fs.readFileSync(path.join(__dirname,'worker.js'),'utf8'),a=worker.indexOf("  async ['delta-final-collect-task']"),b=worker.indexOf('  // Recebe resposta',a);let now=1000,queued=false;
 const runtime=vm.runInNewContext('({'+worker.slice(a,b)+'})',{require,isRobeBusy:()=>false,isOxyFaxinaHold:()=>false,Date:{now:()=>now},Number,String,setTimeout,clearTimeout,controllers:new Map([['test',{browser:{isConnected:()=>true}}]]),isProfileHumanHeld:()=>false,__deltaResolveVirtusRunner:async()=>{now=6000;return{enqueueFinalCollect:async()=>{queued=true}}}});
 const out=await runtime['delta-final-collect-task']({account_login:'test',thread_key:'123456789012345',request_id:'fixture',expires_at:5000});assert.equal(out.error,'final_collect_runtime_deadline');assert.equal(queued,false);
});

test('a hanging runtime resolver returns its deadline without enqueueing or touching the browser',async()=>{
 const worker=fs.readFileSync(path.join(__dirname,'worker.js'),'utf8'),a=worker.indexOf("  async ['delta-final-collect-task']"),b=worker.indexOf('  // Recebe resposta',a);let resolve;
 const runtime=vm.runInNewContext('({'+worker.slice(a,b)+'})',{require,isRobeBusy:()=>false,isOxyFaxinaHold:()=>false,Date,Number,String,setTimeout,clearTimeout,controllers:new Map([['test',{browser:{isConnected:()=>true}}]]),isProfileHumanHeld:()=>false,__deltaResolveVirtusRunner:()=>new Promise(r=>resolve=r)});
 const out=await runtime['delta-final-collect-task']({account_login:'test',thread_key:'123456789012345',request_id:'fixture',expires_at:Date.now()+25});assert.equal(out.error,'final_collect_runtime_deadline');resolve({enqueueFinalCollect:()=>assert.fail('late resolution must not enqueue a read')});await tick();
});
test('waking a sleeping direct account is also bounded by the final collection deadline',async()=>{
 const worker=fs.readFileSync(path.join(__dirname,'worker.js'),'utf8'),a=worker.indexOf("  async ['delta-final-collect-task']"),b=worker.indexOf('  // Recebe resposta',a);let wakes=0;
 const runtime=vm.runInNewContext('({'+worker.slice(a,b)+'})',{require,isRobeBusy:()=>false,isOxyFaxinaHold:()=>false,Date,Number,String,setTimeout,clearTimeout,controllers:new Map(),isProfileHumanHeld:()=>false,wakeDirectForTask:()=>{wakes++;return new Promise(()=>{})},__deltaResolveVirtusRunner:()=>assert.fail('no runtime before wake')});
 const out=await runtime['delta-final-collect-task']({account_login:'test',thread_key:'123456789012345',request_id:'fixture',expires_at:Date.now()+25});assert.equal(out.error,'final_collect_runtime_deadline');assert.equal(wakes,1);
});
