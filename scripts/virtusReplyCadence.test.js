'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{create}=require('./virtusReplyCadence');
const M=60000;
test('distinct response windows cover exact first, recovered-first and negotiation bounds',()=>{
 for(const [opts,range]of [[{},[5*M,18*M]],[{messageAt:1},[M,3*M]],[{ongoing:true},[M,5*M]]]){
  for(const edge of [0,1]){
   const now=100*M,p=create({clock:()=>now,random:()=>edge});
   const row=p.incoming('a','t',{id:'m1',at:now,...opts});
   assert.equal(row.readyAt-now,range[edge]);
  }
 }
});
test('duplicate frames, multiple messages and CT latency do not repeatedly postpone a pending response',async()=>{
 let now=100*M;const p=create({clock:()=>now,random:()=>0,sleep:async ms=>{now+=ms}});
 const first=p.incoming('a','t',{id:'m1',at:now});now+=2*M;
 assert.equal(p.incoming('a','t',{id:'m1',at:now}).readyAt,first.readyAt);
 assert.equal(p.incoming('a','t',{id:'m2',at:now}).readyAt,first.readyAt);
 const out=await p.wait('a','t',{browser:()=>null});assert.equal(out.waitedMs,3*M);
 assert.equal(p.eligibility('a','t').ready,true);
});
test('a sent response changes only that thread to negotiation; waiting one first contact does not block another thread',()=>{
 let now=100*M;const p=create({clock:()=>now,random:()=>0});
 p.incoming('a','first',{id:'f',at:now});p.replied('a','active');
 const next=p.incoming('a','active',{id:'a2',at:now});
 assert.equal(next.kind,'negotiation');assert.equal(next.readyAt-now,M);
 now+=M;assert.equal(p.eligibility('a','active').ready,true);assert.equal(p.eligibility('a','first').ready,false);
});
test('waiting is cancellable within 250ms',async()=>{
 let now=100*M;const c=new AbortController(),p=create({clock:()=>now,random:()=>1,sleep:async ms=>{now+=ms;c.abort(Error('quarantine'))}});
 p.incoming('a','t',{id:'m',at:now});
 await assert.rejects(p.wait('a','t',{browser:()=>null},{signal:c.signal}),/quarantine/);
 assert(now<=100*M+250);
});
test('negotiation classification survives restart without storing message text or raw thread IDs',()=>{
 let now=100*60000,saved;
 const options={clock:()=>now,random:()=>0,readState:()=>saved,saveState:(_account,row)=>{saved=structuredClone(row)}};
 create(options).replied('account','private-thread-id');
 assert.equal(JSON.stringify(saved).includes('private-thread-id'),false);
 now+=60000;const row=create(options).incoming('account','private-thread-id',{id:'new',at:now});
 assert.equal(row.kind,'negotiation');assert.equal(row.readyAt-now,60000);
 now+=31*86400000;
 assert.equal(create(options).incoming('account','private-thread-id',{id:'fresh',at:now}).kind,'first');
});
test('a local pending reply remains visible to the batch handoff until it is sent or expires',()=>{
 let now=100*60000;const p=create({clock:()=>now,random:()=>0});
 p.incoming('a','t',{id:'one',at:now});assert.equal(p.hasPending('a'),true);assert.equal(p.hasPending('b'),false);
 p.replied('a','t');assert.equal(p.hasPending('a'),false);
 p.incoming('a','t',{id:'two',at:now});now+=61*60000;assert.equal(p.hasPending('a'),false);
});
