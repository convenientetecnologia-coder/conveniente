'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),cadence=require('./uiCadence');
test('short UI ranges scale by eight; already long page views keep their bounded dwell',()=>{
 assert.deepEqual(cadence.range(200,800),{min:1600,max:6400,factor:8});
 assert.deepEqual(cadence.range(1000,2000),{min:8000,max:16000,factor:8});
 assert.deepEqual(cadence.range(800,2200),{min:6400,max:17600,factor:8});
 assert.deepEqual(cadence.range(8000,15000),{min:8000,max:15000,factor:1});
 assert.throws(()=>cadence.range(20,10),/invalid_range/);
});
test('a long pause is interruptible and never exceeds the authority deadline or its reserve',async()=>{
 let now=0,steps=0;const page={browser:()=>({__ctIsolatedFlow:{deadlineAt:10000}})};
 const opts={clock:()=>now,sleep:async ms=>{now+=ms;steps++}};
 await assert.rejects(cadence.wait(page,9000,{...opts,reserveMs:2000}),/budget_insufficient/);
 assert.equal(steps,0);await cadence.wait(page,8000,{...opts,reserveMs:2000});assert.equal(now,8000);assert.equal(steps,32);
});
test('inbound, handoff and shutdown abort in the next 250ms guard without leaving a blocked queue',async()=>{
 for(const reason of ['inbound','handoff','shutdown']){let now=0;const c=new AbortController();
  await assert.rejects(cadence.wait({},12000,{clock:()=>now,signal:c.signal,sleep:async ms=>{now+=ms;c.abort(Error(reason))}}),new RegExp(reason));assert.ok(now<=250);}
});
test('lost ownership interrupts even without an abort signal',async()=>{
 let now=0;await assert.rejects(cadence.wait({},10000,{clock:()=>now,sleep:async ms=>now+=ms,guard:()=>{if(now>=500)throw Error('ownership_lost')}}),/ownership_lost/);assert.equal(now,500);
});
