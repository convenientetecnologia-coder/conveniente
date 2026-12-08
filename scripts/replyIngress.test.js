'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{create}=require('./replyIngress');
test('a reply waiting for the profile lock is already single flight',async()=>{
 const run=create();let release,calls=0;const first=run('a',()=>new Promise(resolve=>{calls++;release=resolve}));
 const second=await run('a',()=>{calls++;throw Error('must not queue')});
 assert.deepEqual(second,{ok:false,error:'delta_runtime_not_ready',reason:'account_reply_inflight'});assert.equal(calls,1);
 release({ok:true});await first;assert.equal(await run('a',()=>42),42);
});
test('failure releases the admission and other accounts do not wait',async()=>{
 const run=create();let release;const first=run('a',()=>new Promise(resolve=>release=resolve));
 assert.equal(await run('b',()=>8),8);release();await first;
 await assert.rejects(run('a',()=>{throw Error('actual_failure')}),/actual_failure/);assert.equal(await run('a',()=>9),9);
});
