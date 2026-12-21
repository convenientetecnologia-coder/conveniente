'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),session=require('./accountDirectSession');
function fixture(url='https://www.facebook.com/'){
 let now=0,checks=0;const events=[],page={url:()=>url,isClosed:()=>false,evaluate:async()=>true};
 return {page,events,options:{clock:()=>now,random:()=>0,sleep:async n=>{now+=n;checks++;},onEvent:r=>events.push(r)},get now(){return now;},get checks(){return checks;}};
}
test('startup home settles without an extra navigation or click',async()=>{
 const f=fixture(),r=await session.waitStartupLanding(f.page,f.options);
 assert.equal(r.waited,true);assert.equal(f.now,8000);assert.equal(f.events.at(-1).elapsedMs,8000);
});
test('ready response or human control interrupts only the optional startup pause',async()=>{
 const f=fixture();const r=await session.waitStartupLanding(f.page,{...f.options,interrupt:()=>f.checks>=2});
 assert.equal(r.reason,'priority_work');assert(f.now<=500);
});
test('Messages, challenge and non-Facebook pages never get a home pause',async()=>{
 for(const u of ['https://www.facebook.com/messages/','https://www.facebook.com/checkpoint/','https://example.com/']){
  const f=fixture(u),r=await session.waitStartupLanding(f.page,f.options);assert.equal(r.waited,false);assert.equal(f.now,0);
 }
});

