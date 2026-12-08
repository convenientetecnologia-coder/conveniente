'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {resolve}=require('./finalCollectRuntime');

test('a final read waits for the account operation instead of exhausting retries immediately',async()=>{
 let now=1000,calls=0,waits=0,notified=0;
 const runner={enqueueFinalCollect(){}};
 const out=await resolve({resolveRunner:async()=>{calls++;return now<2000?null:runner},isBusy:()=>now<2000,
  expiresAt:5000,clock:()=>now,sleep:async ms=>{waits++;now+=ms},onWait:()=>notified++});
 assert.equal(out,runner);assert.equal(calls,5);assert.equal(waits,4);assert.equal(notified,1);
});

test('the original deadline bounds a busy operation and no browser runner is created afterwards',async()=>{
 let now=1000;
 await assert.rejects(resolve({resolveRunner:async()=>null,
  isBusy:()=>true,expiresAt:1600,clock:()=>now,sleep:async ms=>{now+=ms}}),/final_collect_runtime_deadline/);
 assert.equal(now,1600);
});

test('an existing runtime remains available even while a Robe callback is waiting for admission',async()=>{
 const runner={enqueueFinalCollect(){}};
 assert.equal(await resolve({resolveRunner:async()=>runner,isBusy:()=>true,expiresAt:5000,clock:()=>1000,
  sleep:()=>assert.fail('existing runtime must not wait for Robe')}),runner);
});

test('an unrelated unavailable runtime is returned immediately rather than treated as busy',async()=>{
 assert.equal(await resolve({resolveRunner:async()=>null,isBusy:()=>false,expiresAt:5000,clock:()=>1000,
  sleep:()=>assert.fail('must not delay terminal unavailability')}),null);
});

test('an account operation beginning during resolution is waited for before another attempt',async()=>{
 let now=1000,busy=false,calls=0;
 const runner={enqueueFinalCollect(){}};
 const out=await resolve({resolveRunner:async()=>{calls++;if(calls===1){busy=true;return null}return runner},
  isBusy:()=>busy,expiresAt:5000,clock:()=>now,sleep:async ms=>{now+=ms;busy=false}});
 assert.equal(out,runner);assert.equal(calls,2);
});

test('an already expired request cannot resolve a runtime',async()=>{
 await assert.rejects(resolve({resolveRunner:()=>assert.fail('expired'),isBusy:()=>false,
  expiresAt:1000,clock:()=>1000}),/final_collect_runtime_deadline/);
});
