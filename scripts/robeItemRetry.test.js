'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const retry=require('./robeItemRetry');
test('transient browser transport and input focus errors are retried before publication',()=>{
 for(const error of [
  'net::ERR_NAME_NOT_RESOLVED at https://www.facebook.com/marketplace/create/item',
  'net::ERR_NAME_NOT_RESOLVED at https://www.facebook.com/marketplace/you/selling',
  'net::ERR_DNS_TIMED_OUT at https://www.facebook.com/marketplace/create/item',
  'net::ERR_CONNECTION_RESET at https://www.facebook.com/marketplace/create/item',
  'net::ERR_CONNECTION_TIMED_OUT at https://www.facebook.com/marketplace/create/item',
  'net::ERR_INTERNET_DISCONNECTED at https://www.facebook.com/marketplace/create/item',
  'net::ERR_ABORTED at https://www.facebook.com/marketplace/create/item',
  'navigation_input_focus_lost'
 ])assert.equal(retry.canRetry({ok:false,published:false,error}),true,error);
});

test('a publish click without a definitive result is never replayed for a transport error',async()=>{
 let calls=0;
 const result=await retry.run({publish:async()=>{calls++;return {ok:false,published:false,publishClicked:true,error:'net::ERR_CONNECTION_RESET',retryable:true};},wait:async()=>{throw Error('must_not_wait');}});
 assert.equal(calls,1);assert.equal(result.published,false);
});

test('DNS and focus failures recover the current item without discarding confirmed batch items',async()=>{
 const counts=new Map(),waits=[],events=[];
 const result=await require('./robeBatchPolicy').executeBatch({count:6,publish:async({index})=>retry.run({
  publish:async()=>{const attempt=(counts.get(index)||0)+1;counts.set(index,attempt);
   if(index===3&&attempt<3)return {ok:false,published:false,error:attempt===1?'net::ERR_NAME_NOT_RESOLVED':'navigation_input_focus_lost'};
   return {ok:true,published:true};},wait:async ms=>waits.push(ms),random:()=>0,onEvent:row=>events.push(row)
 })});
 assert.equal(result.publishedCount,6);assert.equal(result.complete,true);assert.equal(counts.get(3),3);
 for(const index of [0,1,2,4,5])assert.equal(counts.get(index),1);
 assert.deepEqual(waits,[15000,30000]);assert(events.some(e=>e.step==='robe_item_retry_recovered'&&e.consecutiveErrors===0));
});

test('persistent DNS failure stops after five spaced attempts and can still be canceled',async()=>{
 let calls=0;const waits=[];
 const result=await retry.run({publish:async()=>{calls++;return {ok:false,published:false,error:'net::ERR_NAME_NOT_RESOLVED'};},wait:async ms=>waits.push(ms),random:()=>0});
 assert.equal(calls,5);assert.equal(result.retryExhausted,true);assert.deepEqual(waits,[15000,30000,45000,60000]);
 let stop=false;calls=0;
 const canceled=await retry.run({publish:async()=>{calls++;return {ok:false,published:false,error:'net::ERR_NAME_NOT_RESOLVED'};},wait:async()=>{stop=true;},shouldStop:async()=>stop?'profile_paused':null});
 assert.equal(calls,1);assert.equal(canceled.reason,'profile_paused');
});
test('the fourth item retries twice, then continues the same batch without repeating the three confirmed items',async()=>{
 const policy=require('./robeBatchPolicy'),counts=new Map(),events=[],waits=[];
 const result=await policy.executeBatch({count:6,publish:async({index})=>retry.run({
  publish:async()=>{const n=(counts.get(index)||0)+1;counts.set(index,n);return index===3&&n<3?{ok:false,published:false,error:'photo_upload_unconfirmed:photo_preview_unconfirmed',retryable:true}:{ok:true,published:true};},
  wait:async ms=>waits.push(ms),onEvent:r=>events.push(r),random:()=>0
 })});
 assert.equal(result.publishedCount,6);assert.equal(result.complete,true);assert.equal(counts.get(3),3);
 for(const n of [0,1,2,4,5])assert.equal(counts.get(n),1);
 assert.equal(waits.length,2);assert(events.some(r=>r.step==='robe_item_retry_recovered'&&r.attempts===3));
});
test('five failed attempts stop without a sixth submission and record exhaustion',async()=>{
 let n=0;const result=await retry.run({publish:async()=>{n++;return {ok:false,published:false,error:'Node is detached from document',retryable:true};},wait:async()=>{},random:()=>0});
 assert.equal(n,5);assert.equal(result.retryExhausted,true);assert.equal(result.retryAttempts,5);assert.equal(result.published,false);
});
test('a successful next item gets its own fresh retry counter',async()=>{
 for(let item=0;item<2;item++){let n=0;const result=await retry.run({publish:async()=>++n<5?{ok:false,published:false,error:'robe_category_timeout',retryable:true}:{ok:true,published:true},wait:async()=>{},random:()=>0});assert.equal(result.published,true);assert.equal(n,5);}
});
test('an uncertain publication, a security gate and a confirmed item are never submitted twice',async()=>{
 for(const result of [
  {ok:false,published:false,error:'publish_not_confirmed',publicationUncertain:true,retryable:true},
  {ok:false,published:false,error:'rate_limited',retryable:true},
  {ok:false,published:false,error:'account_security:banned',retryable:true},
  {ok:true,published:true,batchStop:'identity_review'}
 ]){let n=0;await retry.run({publish:async()=>{n++;return result;},wait:async()=>{}});assert.equal(n,1);}
});
test('a customer/security stop that arrives during retry delay prevents the next form',async()=>{
 let stop=false,n=0;const result=await retry.run({publish:async()=>{n++;return {ok:false,published:false,error:'photo_network_failed',retryable:true};},wait:async()=>{stop=true;},shouldStop:async()=>stop?'profile_paused':null});
 assert.equal(n,1);assert.equal(result.reason,'profile_paused');assert.equal(result.retryExhausted,false);
});
test('the actual Robe failure handler defers dashboard errors until attempt five and never writes a per-item batch cooldown',async()=>{
 const fs=require('node:fs'),vm=require('node:vm'),source=fs.readFileSync(require.resolve('./robe'),'utf8');
 const a=source.indexOf('    const isNoPhoto = ',source.indexOf('async function startRobeItem(')),b=source.indexOf('    // Em falha:',a);
 assert(a>0&&b>a);
 for(const error of ['photo_upload_unconfirmed:photo_preview_unconfirmed','net::ERR_NAME_NOT_RESOLVED','navigation_input_focus_lost','net::ERR_ABORTED'])for(const attempt of [1,4,5]){
  const calls={marked:0,cooldown:0};
  await vm.runInNewContext('(async()=>{'+source.slice(a,b)+'})()',{
   e:Error(error),errMsg:error,published:false,publicationUncertain:false,
   batch:{retryManaged:true,retryAttempt:attempt,retryMaxAttempts:5},postFlowStarted:true,limitPostingHit:false,
   MARKETPLACE_RATE_LIMIT_ERR:'marketplace_rate_limit_1675004',nome:'a',cooldownApplied:false,robePauseMsSafe:150*60000,
   flowAlertFlags:{shouldMarkRobePostError:()=>true,setRobePostError:async()=>{calls.marked++;}},
   manifestStore:{update:async()=>{calls.cooldown++;}},logIssue:async()=>{},require:name=>name==='./robeItemRetry'?retry:require(name),
   isChromeProtocolSickError:()=>false
  });
  assert.equal(calls.marked,attempt===5?1:0);assert.equal(calls.cooldown,0);
 }
});
