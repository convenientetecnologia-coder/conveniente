'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{wait}=require('./identitySellingReadiness');
test('loaded seller date must settle; blank pages and loading cannot mean no identity action',async()=>{
 let now=0,i=0;const samples=[{ready:false,reason:'selling_loading'},{ready:true,labels:['old']},{ready:true,labels:['today']}];
 const r=await wait({}, {now:()=>now,sleep:async ms=>now+=ms,maxMs:6000,read:async()=>samples[Math.min(i++,2)],matchesDate:label=>label==='today'});
 assert.equal(r.ready,true);assert.equal(now,4000);
});
test('wrong date, loss of network and unreadable lists cannot clear identity',async()=>{
 for(const sample of [{ready:false,reason:'selling_offline'},{ready:false,reason:'not_selling'},{ready:true,labels:['old']}]){
  let now=0;const r=await wait({}, {now:()=>now,sleep:async ms=>now+=ms,maxMs:4000,read:async()=>sample,matchesDate:label=>label==='today'});assert.equal(r.ready,false);
 }
 await assert.rejects(wait({}, {assertHealthy:async()=>{throw Error('mobile_transport_not_healthy')}}),/transport_not_healthy/);
});
