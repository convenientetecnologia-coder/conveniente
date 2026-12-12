'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(require.resolve('./worker'),'utf8'),start=source.indexOf('function __deltaScheduleWaitingThreadRead('),end=source.indexOf('\nfunction __deltaIsFacebookSystemPromptLine',start);
test('real background read pump preserves the thread and original timestamp while deferred, without an immediate restart loop',async()=>{
 const timers=[],queues=new Map(),original={messageAt:1000,text:'original'},key='123456789012345';let reads=0;
 const ctx={Date,Map,Number,Math,Promise,__deltaWaitingReadQueue:queues,isProfileHumanHeld:()=>false,
  setTimeout:(fn,ms)=>{const timer={fn,ms,unref(){}};timers.push(timer);return timer},
  __deltaWaitingReadCooldownOk:()=>true,__deltaResolveVirtusRunner:async()=>({getQueueDepth:()=>0,enqueueReadWaitingThread:async()=>{reads++;return reads===1?{ok:false,deferred:true,retryAt:Date.now()+120000}:{ok:true,empty:true}}}),
  __deltaMarkWaitingReadCooldown:()=>{},require:()=>({verifiedTimestamp:()=>null}),DELTA_HISTORY_LOOKBACK_MS:43200000,logger:{info(){}},sleep:async()=>{}};
 const api=vm.runInNewContext(source.slice(start,end)+'\n({schedule:__deltaScheduleWaitingThreadRead,pump:__deltaPumpWaitingRead})',ctx);
 api.schedule('account',key,original);assert.equal(timers.length,1);await api.pump('account');
 const q=queues.get('account');assert.equal(reads,1);assert.equal(q.running,false);assert.equal(q.threads[0],key);assert.equal(q.originals.get(key),original);assert.equal(timers.length,2);assert.ok(timers[1].ms>110000);
 api.schedule('account',key,original);assert.equal(timers.length,2,'new duplicate cannot bypass scheduled pause');
 timers[1].fn();await new Promise(setImmediate);assert.equal(reads,2);assert.equal(q.threads.length,0);assert.equal(q.retryTimer,null);
});
test('waiting-thread DOM work requests paced observation while final collection remains an urgent read',()=>{
 const delta=fs.readFileSync(require.resolve('./virtusDelta'),'utf8'),start=delta.indexOf('    enqueueReadWaitingThread:');
 assert.match(delta.slice(start,delta.indexOf('\n    enqueueDeltaGreetingFlow',start)),/\},'observe',\{cadenced:true,retainForReply:true\}\)/);
 assert.match(delta.slice(delta.indexOf('        request.onStage?.(\'opening_thread\')'),start),/'reply',\{priority:true,propagateError:true,readOnly:true/);
});

test('real waiting-read pump forwards a verified client message before the read returns its chair and never injects it twice',async()=>{
 const queues=new Map(),key='123456789012345',original={messageAt:1000},q={running:true,threads:[key],originals:new Map([[key,original]])};queues.set('account',q);let onChair=false,injections=0;
 const ctx={Date,Number,Math,Promise,__deltaWaitingReadQueue:queues,isProfileHumanHeld:()=>false,setTimeout:()=>{throw Error('no retry expected')},
  __deltaWaitingReadCooldownOk:()=>true,__deltaResolveVirtusRunner:async()=>({getQueueDepth:()=>0,enqueueReadWaitingThread:async({onRead})=>{onChair=true;const read={ok:true,text:'client',message_at:1000};onRead(read);assert.equal(injections,1);onChair=false;return read}}),
  __deltaWaitingReadInject:new Map([['account',()=>{assert.equal(onChair,true);injections++}]]),__deltaMarkWaitingReadCooldown(){},require:()=>({verifiedTimestamp:()=>1000}),DELTA_HISTORY_LOOKBACK_MS:43200000,logger:{info(){}},sleep:async()=>{}};
 const api=vm.runInNewContext(source.slice(start,end)+'\n({pump:__deltaPumpWaitingRead})',ctx);await api.pump('account');assert.equal(injections,1);assert.equal(q.running,false);
});
