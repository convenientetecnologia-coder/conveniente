'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{reconcile}=require('./businessAttemptRecovery');
test('terminal unknown is historical and requires no further transport mutation',async()=>{
 for(const state of ['released','canceled','expired','unknown','failed']){
  const status={state};assert.equal(await reconcile({client:{},old:{},status}),status);
 }
});
test('abandoned active chair closes with original uncertainty before another attempt',async()=>{
 const calls=[],old={operationId:'previous',sent:true,result:'unknown'},client={
  async controlRequest(url,body){calls.push({url,body});return{state:'releasing',releaseAccepted:true}},
  async request(url){calls.push({url});return{state:'released'}}
 };
 const result=await reconcile({client,old,status:{state:'active',leaseId:'lease',leaseGeneration:5,carrierGeneration:'generation'},pause:async()=>{}});
 assert.equal(result.state,'released');assert.equal(calls[0].url,'/previous/cancel');assert.equal(calls[0].body.businessResult,'unknown');
 assert.equal(calls[0].body.leaseGeneration,5);assert.equal(calls[1].url,'/previous');assert.equal(old.result,'unknown');
});
test('queued old request is cancelled without fabricating a business result',async()=>{
 let called=false;const client={async controlRequest(url,body){assert.equal(url,'/previous/cancel-queued');assert.deepEqual(body,{expectedState:'queued'});called=true;return{state:'canceled'}}};
 assert.equal((await reconcile({client,old:{operationId:'previous'},status:{state:'queued'}})).state,'canceled');assert(called);
});
test('closure timeout or network failure cannot pretend the old chair is free',async()=>{
 let now=0;await assert.rejects(reconcile({client:{async request(){return{state:'releasing'}}},old:{operationId:'previous'},status:{state:'releasing'},clock:()=>now,pause:async ms=>now+=ms,timeoutMs:10}),/transport_not_closed/);
 await assert.rejects(reconcile({client:{async request(){throw Error('network unavailable')}},old:{operationId:'previous'},status:{state:'releasing'},pause:async()=>{}}),/network unavailable/);
});
test('cancelled caller never mutates an active old transport',async()=>{
 const abort=new AbortController();abort.abort(Error('caller cancelled'));
 await assert.rejects(reconcile({client:{controlRequest:()=>assert.fail('mutation after abort')},old:{},status:{state:'active'},signal:abort.signal}),/caller cancelled/);
});
