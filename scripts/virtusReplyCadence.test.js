'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{create}=require('./virtusReplyCadence');
test('response wait is anchored to detection and not added again by retries or CT latency',async()=>{
 let now=100000;const waits=[],p=create({clock:()=>now,random:()=>0,sleep:async ms=>{waits.push(ms);now+=ms}}),page={browser:()=>null};
 p.incoming('a','t',{id:'m1',at:now});now+=10000;
 const out=await p.wait('a','t',page);assert.equal(out.waitedMs,5000);assert.equal(now,115000);
 await p.wait('a','t',page);assert.equal(now,115000);
 p.incoming('a','t',{id:'m1',at:now});await p.wait('a','t',page);assert.equal(now,115000);
 p.incoming('a','t',{id:'m2',at:now});now+=90000;await p.wait('a','t',page);assert.equal(now,205000);
});
test('reaction covers 15 and 90 seconds and cancels within 250ms',async()=>{
 for(const [rng,duration] of [[0,15000],[.999999,90000]]){let now=10000;const c=new AbortController(),p=create({clock:()=>now,random:()=>rng,sleep:async ms=>{now+=ms;c.abort(Error('quarantine'))}});const entry=p.incoming('a','t',{id:'m',at:now});assert.equal(entry.readyAt-now,duration);await assert.rejects(p.wait('a','t',{browser:()=>null},{signal:c.signal}),/quarantine/);assert(now<=10250);}
});
