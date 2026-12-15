'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const s=fs.readFileSync(require.resolve('./virtusDelta'),'utf8');
const makeQueue=vm.runInNewContext('('+s.slice(s.indexOf('function createSerialQueue(opts)'),s.indexOf('\nasync function loadCookies('))+')',{setTimeout,clearTimeout});
const tick=()=>new Promise(setImmediate);
test('a drain fences new actions and lets the running send finish before pause',async()=>{
 const q=makeQueue(),events=[];let finish;
 const sent=q(async()=>{await new Promise(r=>finish=r);events.push('sent')},{priority:'reply'});
 await tick();assert(q.hasReplyPending());
 const held=q.holdForHandoff(1000).then(release=>{events.push('held');return release});
 await tick();assert.deepEqual(events,[]);finish();const release=await held;await sent;
 assert.deepEqual(events,['sent','held']);assert.equal(q.hasReplyPending(),false);
 const reply=await q(()=>assert.fail('must not start'),{priority:'reply',blockedValue:{ok:false}});
 assert.equal(reply.ok,false);release();await q(()=>events.push('resumed'));assert.equal(events.at(-1),'resumed');
});
test('slow sender times out without being interrupted and the next action still runs',async()=>{
 const q=makeQueue();let finish;
 const sent=q(()=>new Promise(r=>finish=r));await tick();
 await assert.rejects(q.holdForHandoff(12),/drain_timeout/);
 assert(q.isRunning());finish();await sent;assert.equal(await q(()=>42),42);
});
test('a pending reply behind an observation completes before handoff',async()=>{
 const q=makeQueue();let done;
 const action=q(()=>new Promise(r=>done=r));await tick();
 const reply=q(()=>42,{priority:'reply'});assert(q.hasReplyPending());
 const held=q.holdForHandoff(500);done();await action;assert.equal(await reply,42);
 const release=await held;assert.equal(q.getDepth(),0);release();
});
test('recent pending reply defers publish/renew exactly once, ID and old inbound do not get the hot delay',async()=>{
 const {prepare}=require('./virtusHandoffGuard');
 const time=1000000,clock=()=>time, state={phase:'hot',lastInboundAt:time-299999};
 const opts={clock,random:()=>0,state:()=>state,pending:()=>true,runners:[],purpose:'publish'};
 for(const purpose of ['publish','renew']){
  const result=await prepare({...opts,purpose});assert.equal(result.retryAt,time+300000);
  assert.equal((await prepare({...opts,purpose,random:()=>1})).retryAt,time+600000);
 }
 assert.equal((await prepare({...opts,purpose:'id',pending:()=>false})).ok,true);
 state.lastInboundAt=time-300000;
 assert.equal((await prepare({...opts,pending:()=>false})).ok,true);
 state.workDeferredUntil=time+1000;assert.equal((await prepare({...opts,pending:()=>false})).retryAt,time+1000);
});
test('a new pending reply during the wait cancels transfer and releases both runners',async()=>{
 const {prepare}=require('./virtusHandoffGuard');let released=0,pending=false;
 const runners=[1,2].map(()=>({holdForHandoff:async()=>{pending=true;return ()=>released++}}));
 const out=await prepare({runners,state:()=>({phase:'hot',lastInboundAt:Date.now()}),pending:()=>pending,purpose:'renew'});
 assert.equal(out.ok,false);assert.equal(released,2);assert.equal(out.reason,'active_reply');
});
test('a stalled runner startup shares the drain budget, never pauses a late runner',async()=>{
 const {prepare}=require('./virtusHandoffGuard');let complete,held=false;
 const lazy=new Promise(r=>complete=r);
 const out=await prepare({runners:[lazy],timeoutMs:15,purpose:'publish'});
 assert.equal(out.ok,false);complete({holdForHandoff(){held=true}});await tick();assert.equal(held,false);
});
