'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {create}=require('./proxyPriorityAdmission');
const {createProfileActionLock}=require('./profileActionLock');
const {VirtusTurn}=require('./virtusTurn');

function fixture({wait=true}={}) {
 let pendingSignal,grant,ran=false,release=0;
 const lock=createProfileActionLock().run;
 const lease={hop:{},snapshot:()=>({healthy:true}),close:async()=>release++};
 const turn=new VirtusTurn({rail:{flip(){},trafficSnapshot:()=>({})},prove:async()=>{},acquire:({signal})=>{
  pendingSignal=signal;
  return wait?new Promise((resolve,reject)=>{grant=()=>resolve(lease);signal.addEventListener('abort',()=>reject(signal.reason),{once:true})}):Promise.resolve(lease);
 }});
 const run=create({lock,getProxy:()=>({turn}),cancelPending:()=>{},skipPosting:()=>{}});
 return {lock,turn,run,get signal(){return pendingSignal},get grant(){return grant},get released(){return release},action:async()=>{ran=true;return {ok:true}},get ran(){return ran}};
}

test('reply reaches the profile after canceling a passive chair wait outside its lock',async()=>{
 const f=fixture();
 const collect=f.lock('account',()=>f.turn.run('observe',f.action));
 const canceled=assert.rejects(collect,/observation_superseded/);
 await new Promise(setImmediate);
 const reply=f.run('account','reply',async()=>({sent:true}));
 await canceled;assert.equal((await reply).sent,true);
 assert.equal(f.ran,false);assert.equal(f.released,0);
});

test('human also cancels an ungranted posting admission before taking its profile lock',async()=>{
 const lock=createProfileActionLock().run,cancel=new AbortController();let skip=0;
 const posting=lock('account',()=>new Promise((resolve,reject)=>cancel.signal.addEventListener('abort',()=>reject(cancel.signal.reason),{once:true})));
 const canceled=assert.rejects(posting,/human_priority/);await new Promise(setImmediate);
 const run=create({lock,getProxy:()=>({turn:{cancelWaitingObservation(){}}}),skipPosting:()=>skip++,cancelPending:()=>cancel.abort(Error('human_priority'))});
 assert.equal(await run('account','human',async()=>true),true);await canceled;assert.equal(skip,1);
});

test('reply and human leave a granted action intact and wait for its normal release',async()=>{
 for(const priority of ['reply','human']) {
  const f=fixture({wait:false});let finish,started;
  const ready=new Promise(resolve=>started=resolve);
  const active=f.lock('account',()=>f.turn.run('observe',async()=>{started();await new Promise(resolve=>finish=resolve);return {ok:true}}));
  await ready;let next=false;
  const queued=f.run('account',priority,async()=>{next=true});await new Promise(setImmediate);
  assert.equal(f.signal.aborted,false);assert.equal(next,false);assert.equal(f.released,0);
  finish();await active;await queued;assert.equal(next,true);assert.equal(f.released,1);
 }
});

test('non-proxy profiles retain normal locking without proxy cancellation',async()=>{
 let locked=0;
 const run=create({lock:async(nome,action)=>{locked++;return action()},getProxy:()=>null,cancelPending:()=>assert.fail(),skipPosting:()=>assert.fail()});
 assert.equal(await run('account','human',async()=>42),42);assert.equal(locked,1);
});
