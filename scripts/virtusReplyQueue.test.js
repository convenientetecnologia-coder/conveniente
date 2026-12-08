'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(require.resolve('./virtusDelta'),'utf8');
const a=source.indexOf('function createSerialQueue(opts)'),b=source.indexOf('\nasync function loadCookies(',a);
const create=vm.runInNewContext('('+source.slice(a,b)+')',{Date,Promise,Error});
const x=source.indexOf("  const enqueue=(fn,intent='observe',options={})=>"),y=source.indexOf('\n',x);
const wrap=vm.runInNewContext('(serialQueue,proxySession)=>{'+source.slice(x,y)+';return enqueue}',{});
const tick=()=>new Promise(setImmediate);
test('ordinary reply cancels an ungranted passive task already running in the runtime queue',async()=>{
 const {VirtusTurn}=require('./virtusTurn'),q=create(),events=[],cleanup=new AbortController();
 const turn=new VirtusTurn({rail:{flip(){},close:async()=>{},trafficSnapshot:()=>({})},prove:async()=>{},acquire:async({intent,signal})=>{
  events.push('request:'+intent);
  if(intent==='observe')return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>{events.push('passive_canceled');reject(signal.reason)},{once:true}));
  return {operationId:'reply-fixture',hop:{},snapshot:()=>({healthy:true}),close:async()=>events.push('released')};
 }});
 const enqueue=wrap(q,{turn,run:(...args)=>turn.run(...args)});
 const passive=enqueue(()=>assert.fail('passive without chair cannot touch DOM'),'observe',{signal:cleanup.signal});
 try{
  await tick();await tick();assert.equal(turn.state,'waiting');
  const reply=enqueue(async()=>{events.push('reply');return {ok:true}},'reply');
  await tick();assert.ok(events.includes('passive_canceled'),'ready reply must cancel before waiting in the serial queue');
  assert.equal((await reply).ok,true);await passive;
  assert.deepEqual(events,['request:observe','passive_canceled','request:reply','reply','released']);
 }finally{cleanup.abort();await turn.close()}
});
test('ordinary reply during opening does not cancel startup or touch a browser',async()=>{
 let canceled=0,ran=0;const q=create({isBlocked:()=>true}),enqueue=wrap(q,{turn:{cancelWaitingObservation(){canceled++}},run(){ran++}});
 assert.equal((await enqueue(()=>assert.fail('no DOM'),'reply')).reason,'host_opening_batch');assert.equal(canceled,0);assert.equal(ran,0);
});
test('ordinary reply cannot cancel granted work and preserves queued reply order',async()=>{
 const {VirtusTurn}=require('./virtusTurn'),q=create(),events=[];let release,interrupted=false;
 const turn=new VirtusTurn({rail:{flip(){},close:async()=>{},trafficSnapshot:()=>({})},prove:async()=>{},acquire:async({intent,signal})=>{
  const onAbort=()=>{interrupted=true};signal.addEventListener('abort',onAbort,{once:true});
  return {operationId:'active-fixture',hop:{},snapshot:()=>({healthy:true}),close:async()=>signal.removeEventListener('abort',onAbort)};
 }}),enqueue=wrap(q,{turn,run:(...args)=>turn.run(...args)});
 const passive=enqueue(()=>new Promise(resolve=>release=()=>{events.push('passive_done');resolve()}));await tick();await tick();
 const first=enqueue(async()=>events.push('reply1'),'reply'),second=enqueue(async()=>events.push('reply2'),'reply');await tick();assert.deepEqual(events,[]);
 release();await Promise.all([passive,first,second]);assert.deepEqual(events,['passive_done','reply1','reply2']);assert.equal(interrupted,false);await turn.close();
});
test('reply wins when it arrives before the selected passive callback has started',async()=>{
 const {VirtusTurn}=require('./virtusTurn'),q=create(),events=[];
 const turn=new VirtusTurn({rail:{flip(){},close:async()=>{},trafficSnapshot:()=>({})},prove:async()=>{},acquire:async({intent})=>{
  events.push(intent);return {hop:{},snapshot:()=>({healthy:true}),close:async()=>{}};
 }}),enqueue=wrap(q,{turn,run:(...args)=>turn.run(...args)});
 const passive=enqueue(async()=>events.push('passive_action'));
 const reply=enqueue(async()=>{events.push('reply_action');return {ok:true}},'reply');
 await Promise.all([passive,reply]);assert.deepEqual(events,['reply','reply_action','observe','passive_action']);await turn.close();
});
test('queued replies retain FIFO ahead of background work after opening is released',async()=>{
 let blocked=true;const q=create({isBlocked:()=>blocked}),events=[];
 const enqueue=wrap(q,{turn:{cancelWaitingObservation(){}},run:async(intent,fn)=>{events.push(intent);return fn()}});
 const passive=enqueue(async()=>events.push('background'));
 blocked=false;
 const first=enqueue(async()=>events.push('reply1'),'reply'),second=enqueue(async()=>events.push('reply2'),'reply');
 await Promise.all([passive,first,second]);assert.deepEqual(events,['reply','reply1','reply','reply2','observe','background']);
});
test('a signal canceled before dispatch removes its selected slot without late browser work',async()=>{
 const q=create(),abort=new AbortController();let ran=false;
 const task=q(async()=>{ran=true},{signal:abort.signal});abort.abort(Error('expired_before_dispatch'));
 await assert.rejects(task,/expired_before_dispatch/);await tick();assert.equal(ran,false);assert.equal(q.getDepth(),0);assert.equal(q.isRunning(),false);
});
test('opening and pause are checked again before a selected callback starts',async()=>{
 let blocked=false,ran=false;const q=create({isBlocked:()=>blocked}),enqueue=wrap(q,{turn:{cancelWaitingObservation(){}},run:async(_intent,fn)=>fn()});
 const reply=enqueue(()=>{ran=true},'reply');blocked=true;assert.equal((await reply).reason,'host_opening_batch');assert.equal(ran,false);
 blocked=false;const job=enqueue(()=>{ran=true});q.setPaused(true);await tick();assert.equal(ran,false);q.setPaused(false);await job;assert.equal(ran,true);
});
test('final reads retain priority above ordinary replies while ordinary replies retain FIFO',async()=>{
 const q=create(),calls=[],enqueue=wrap(q,{turn:{cancelWaitingObservation(){}},run:async(_intent,fn)=>fn()});
 const background=enqueue(async()=>calls.push('background')),first=enqueue(async()=>calls.push('reply1'),'reply'),second=enqueue(async()=>calls.push('reply2'),'reply');
 const final=enqueue(async()=>calls.push('final'),'reply',{priority:true,readOnly:true});
 await Promise.all([background,first,second,final]);assert.deepEqual(calls,['final','reply1','reply2','background']);
});
