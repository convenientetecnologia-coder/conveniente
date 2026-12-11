'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{Coordinator}=require('./indexCoordinator'),worker=require('./indexClient');

test('runtime repair yields an ungranted posting without canceling a waiting reply from the same account',async()=>{
 let queued=0,ready;const both=new Promise(resolve=>ready=resolve);
 const request=async m=>{if(m.action==='enqueue'){if(++queued===2)ready();return {ok:true,state:'queued'}}return {ok:true,state:'canceled'}};
 const replyStop=new AbortController();
 const posting=worker.begin({nome:'runtime-yield-fixture',purpose:'publish'},{request,pollMs:60000});posting.catch(()=>{});
 const reply=worker.begin({nome:'runtime-yield-fixture',purpose:'virtus',intent:'reply',signal:replyStop.signal},{request,pollMs:60000});reply.catch(()=>{});
 await both;
 assert.equal(worker.cancelPending('runtime-yield-fixture',{purpose:'publish',reason:'proxy_runtime_recovery_priority'}),1);
 await assert.rejects(posting,/proxy_runtime_recovery_priority/);
 assert.equal(await Promise.race([reply.then(()=>false,()=>false),Promise.resolve(true)]),true);
 replyStop.abort(Error('test-cleanup'));await assert.rejects(reply,/test-cleanup/);
});
test('single IPC status failure is unhealthy until the same operation receives a fresh status',async()=>{
 let timer,fail=false;const state={healthy:true,absoluteDeadline:Math.floor(Date.now()/1000)+60};
 const remote=await worker.begin({nome:'fixture',purpose:'publish'},{request:async m=>{
  if(m.action==='status'&&fail)throw Error('timeout');
  return {ok:true,state:'granted',operationId:'same',snapshot:state};
 },setTimer:fn=>{timer=fn;return {unref(){}}},clearTimer:()=>{}});
 fail=true;await timer();assert.equal(remote.snapshot().healthy,false);assert.equal(remote.snapshot().statusError,'timeout');assert.equal(remote.snapshot().closed,false);
 fail=false;await timer();assert.equal(remote.snapshot().healthy,true);assert.equal(remote.snapshot().statusError,null);assert.equal(remote.operationId,'same');await remote.close();
});
test('status waits through a sixteen-second Index pause within the existing thirty-second freshness limit',async()=>{
 let timer,statusTimeout;
 const remote=await worker.begin({nome:'slow-index-fixture',purpose:'virtus',intent:'observe'},{request:async(message,timeoutMs)=>{
  if(message.action==='status'){
   statusTimeout=timeoutMs;
   let reply,deadline;
   try{return await Promise.race([new Promise(resolve=>reply=setTimeout(()=>resolve({ok:true,state:'granted',snapshot:{healthy:true,absoluteDeadline:Date.now()/1000+90}}),16000)),new Promise((_,reject)=>deadline=setTimeout(()=>reject(Error('timeout')),timeoutMs))])}
   finally{clearTimeout(reply);clearTimeout(deadline)}
  }
  return {ok:true,state:'granted',operationId:'same-slow-chair',snapshot:{healthy:true,absoluteDeadline:Date.now()/1000+90}};
 },setTimer:fn=>{timer=fn;return{unref(){}}},clearTimer(){}});
 await timer();
 assert.equal(remote.snapshot().healthy,true);
 assert.equal(remote.snapshot().statusError,null);
 assert.equal(statusTimeout,30000);
 assert.equal(remote.operationId,'same-slow-chair');await remote.close();
});
test('worker declares work; Index obtains, confirms and releases the actual chair',async()=>{
 const events=[];let phase='active',proved=false,readyCalls=0,cleared=0;
 const broker=new Coordinator({acquire:async options=>{events.push('index_acquire');assert.equal(await options.isReady(),true);return {operationId:'fixture-operation',hop:{host:'127.0.0.1',port:41004},snapshot:()=>({phase,healthy:true}),possibleSideEffect:async()=>events.push('index_effect'),confirm:async()=>events.push('index_confirm'),close:async()=>{events.push('index_release');phase='release_requested'},reconcileClosed:async()=>proved}}});
 const request=async message=>{try{return message.action==='enqueue'?broker.enqueue(message.job,'worker',{ready:ticket=>worker.ready(ticket)}):await broker.command(message.ticket,'worker',message.action,message.stage)}catch(error){return {ok:false,error:error.message}}};
 const remote=await worker.begin({nome:'fixture',purpose:'virtus',intent:'reply',isReady:async()=>{readyCalls++;return true}},{request,pollMs:0,setTimer:()=>({unref(){}}),clearTimer:()=>cleared++});
 assert.equal(remote.operationId,'fixture-operation');assert.equal(remote.hop.port,41004);assert.equal(readyCalls,1);
 await remote.possibleSideEffect();await remote.confirm();await remote.close();assert.equal(cleared,1);assert.equal(remote.snapshot().healthy,false);assert.equal(await remote.reconcileClosed(),false);
 proved=true;assert.equal(await remote.reconcileClosed(),true);assert.deepEqual(events,['index_acquire','index_effect','index_confirm','index_release']);
});
test('Index unavailable cannot turn into direct Internet or a fabricated grant',async()=>{
 const abort=new AbortController();let requested=0;
 await assert.rejects(worker.begin({nome:'fixture',purpose:'virtus',signal:abort.signal,onWait:()=>abort.abort(Error('operator canceled'))},{request:async()=>{requested++;return {ok:false,error:'ipc_send_failed'}},pollMs:0}),/operator canceled/);assert.ok(requested>=1);
});

test('unhealthy lease is returned even while its worker stays alive, unblocking the same account only after closure proof',async()=>{
 let healthy=true,phase='active',proof=false,timer,closed=0;const broker=new Coordinator({acquire:async()=>({operationId:'expired-operation',hop:{port:1},snapshot:()=>({healthy,phase}),close:async()=>{closed++;phase='release_requested'},reconcileClosed:async()=>proof})});
 const request=async m=>{try{return m.action==='enqueue'?broker.enqueue(m.job,'worker',{ready:id=>worker.ready(id)}):await broker.command(m.ticket,'worker',m.action,m.stage)}catch(e){return{ok:false,error:e.message}}};
 const old=await worker.begin({nome:'account',purpose:'publish'},{request,pollMs:0,setTimer:fn=>{timer=fn;return{unref(){}}},clearTimer:()=>{}});
 const human={id:require('crypto').randomUUID(),nome:'account',purpose:'virtus',intent:'human'};broker.enqueue(human,'worker');await new Promise(setImmediate);assert.equal(broker.jobs.get(human.id).state,'queued');
 healthy=false;await timer();assert.equal(closed,1);assert.equal(old.snapshot().healthy,false);assert.equal(broker.jobs.get(human.id).state,'queued');proof=true;healthy=true;await broker.sweep();for(let i=0;i<10&&broker.jobs.get(human.id).state!=='granted';i++)await new Promise(setImmediate);assert.equal(broker.jobs.get(human.id).state,'granted');
});

test('worker waits for the existing authority mutation longer than the short status deadline and never replays it',async()=>{
 const calls=[];
 const remote=await worker.begin({nome:'fixture',purpose:'publish'},{
  request:async(message,timeoutMs)=>{calls.push({action:message.action,timeoutMs});return {ok:true,state:'granted',operationId:'same',snapshot:{healthy:true,absoluteDeadline:Math.floor(Date.now()/1000)+300}}},
  setTimer:()=>({unref(){}}),clearTimer:()=>{}
 });
 await remote.possibleSideEffect();
 await remote.confirm();
 await remote.close();
 assert.equal(calls.filter(x=>x.action==='effect').length,1);
 for(const action of ['effect','confirm','close'])assert.equal(calls.find(x=>x.action===action).timeoutMs,120000);
 assert.equal(calls.find(x=>x.action==='enqueue').timeoutMs,15000);
});

test('closing one waiting account cancels admission and lets another account obtain the chair',async()=>{
 const calls=[];let queued;
 const waiting=new Promise(resolve=>queued=resolve);
 const broker=new Coordinator({acquire:async options=>{
  if(options.nome==='closing')return new Promise((resolve,reject)=>options.signal.addEventListener('abort',()=>reject(options.signal.reason),{once:true}));
  return{operationId:'other-operation',hop:{port:1},snapshot:()=>({phase:'active',healthy:true}),possibleSideEffect:async()=>calls.push('other_effect'),close:async()=>calls.push('other_closed')};
 }});
 const request=async m=>{try{const out=m.action==='enqueue'?broker.enqueue(m.job,'worker',{ready:id=>worker.ready(id)}):await broker.command(m.ticket,'worker',m.action,m.stage);if(m.job.nome==='closing'&&m.action==='enqueue')queued();return out}catch(e){return{ok:false,error:e.message}}};
 const closing=worker.begin({nome:'closing',purpose:'publish'},{request,pollMs:0});closing.catch(()=>{});await waiting;await new Promise(setImmediate);
 const other=worker.begin({nome:'other',purpose:'publish'},{request,pollMs:0,setTimer:()=>({unref(){}}),clearTimer(){}});
 assert.equal(worker.cancelPending('closing'),1);await assert.rejects(closing,/proxy_job_canceled/);
 const lease=await other;await lease.possibleSideEffect();await lease.close();
 assert.deepEqual(calls,['other_effect','other_closed']);assert.equal(broker.snapshot().jobs.some(j=>j.nome==='closing'&&j.state==='granted'),false);
});

test('closing-pending cancellation cannot cancel an account already using its granted chair',async()=>{
 const calls=[];
 const lease=await worker.begin({nome:'active-close-fixture',purpose:'publish'},{request:async m=>{calls.push(m.action);return{ok:true,state:'granted',operationId:'active',snapshot:{healthy:true}}},setTimer:()=>({unref(){}}),clearTimer(){}});
 assert.equal(worker.cancelPending('active-close-fixture'),0);assert.equal(lease.snapshot().healthy,true);assert.equal(calls.includes('cancel'),false);
 await lease.close();assert.equal(calls.filter(c=>c==='close').length,1);
});

test('a grant arriving after cancellation is returned without starting or performing a browser action',async()=>{
 let release,requested;const entered=new Promise(resolve=>requested=resolve),calls=[];
 const pending=worker.begin({nome:'grant-race-fixture',purpose:'publish'},{request:async m=>{calls.push(m.action);if(m.action==='enqueue'){requested();return new Promise(resolve=>release=()=>resolve({ok:true,state:'granted',operationId:'late',snapshot:{healthy:true}}))}return{ok:true,state:'closed'}}});pending.catch(()=>{});
 await entered;assert.equal(worker.cancelPending('grant-race-fixture'),1);release();await assert.rejects(pending,/proxy_job_canceled/);
 assert.deepEqual(calls,['enqueue','cancel']);assert.equal(worker.cancelPending('grant-race-fixture'),0);
});

test('a close scope rejects a later queued admission and always releases its guard after failure',async()=>{
 let calls=0;
 await assert.rejects(worker.duringClose('close-scope-fixture',async()=>{
  assert.equal(worker.isClosing('close-scope-fixture'),true);
  await worker.duringClose('close-scope-fixture',async()=>{assert.equal(worker.isClosing('close-scope-fixture'),true)});
  await assert.rejects(worker.begin({nome:'close-scope-fixture',purpose:'publish'},{request:async()=>calls++}),/proxy_job_canceled/);
  throw Error('close-failed-fixture');
 }),/close-failed-fixture/);
 assert.equal(calls,0);assert.equal(worker.isClosing('close-scope-fixture'),false);
 const lease=await worker.begin({nome:'close-scope-fixture',purpose:'publish'},{request:async()=>({ok:true,state:'granted',operationId:'new',snapshot:{healthy:true}}),setTimer:()=>({unref(){}}),clearTimer(){}});await lease.close();
});

test('deactivation can enter the real profile lock after canceling an admission held by its previous owner',async()=>{
 const lock=require('../profileActionLock').createProfileActionLock();let queued;const waiting=new Promise(resolve=>queued=resolve),events=[];
 const posting=lock.run('lock-close-fixture',async()=>{
  try{await worker.begin({nome:'lock-close-fixture',purpose:'publish'},{pollMs:60000,request:async m=>{if(m.action==='enqueue'){queued();return{ok:true,state:'queued'}}return{ok:true,state:'canceled'}}});assert.fail('canceled operation cannot start')}
  catch(e){assert.equal(e.message,'proxy_job_canceled');assert.equal(worker.isClosing('lock-close-fixture'),true);events.push('waiting_admission_canceled')}
 });
 await waiting;
 const close=worker.duringClose('lock-close-fixture',()=>lock.run('lock-close-fixture',async()=>events.push('browser_closed')));
 await Promise.all([posting,close]);assert.deepEqual(events,['waiting_admission_canceled','browser_closed']);assert.equal(lock.pendingCount(),0);assert.equal(worker.isClosing('lock-close-fixture'),false);
});
