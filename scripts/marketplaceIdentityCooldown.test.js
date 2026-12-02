'use strict';
const fs=require('fs'),vm=require('vm'),test=require('node:test'),assert=require('node:assert/strict'),policy=require('./marketplaceIdentityState');
test('ID hold is wall clock even when account is offline, then resets only that pause once',async()=>{
 const source=fs.readFileSync(require.resolve('./worker'),'utf8'),a=source.indexOf('async function normalizeCooldown('),b=source.indexOf('function _robeBlockedByFromMeta',a);
 let now=1000,man=policy.submitted({}, {now,day:'2026-12-02'}),updates=0;
 const fn=vm.runInNewContext(source.slice(a,b)+';normalizeCooldown',{
  Date:{now:()=>now},require:()=>({...policy,holdUntil:m=>policy.holdUntil(m,now)}),controllers:new Map(),robeMeta:{},
  manifestStore:{read:async()=>man,update:async(_id,fn)=>{updates++;man=await fn(man);return man}},releaseLimitPostingIfExpired:async()=>{},issues:{append:async()=>{}}
 });
 assert.equal(await fn('x'),24*3600);assert.equal(updates,0);
 now+=23*3600000;assert.equal(await fn('x'),3600);assert.equal(updates,0);
 now+=3600000;assert.equal(await fn('x'),0);assert.equal(updates,1);assert.equal(man.robeCooldownRemainingMs,0);assert(policy.state(man,now).pending);
 assert.equal(await fn('x'),0);assert.equal(updates,1);
});
test('manual release cannot shorten the ID review hold and does not erase the pending state',()=>{
 const man=policy.submitted({}, {now:1000,day:'2026-12-02'}),release=require('./robeManualRelease').releaseRobeCooldownForOperator(man,{now:2000,nome:'x'});
 assert.equal(release.released,false);assert.equal(release.blockedReason,'identity_review');assert.equal(man.robeCooldownUntil,1000+policy.HOLD_MS);
});
