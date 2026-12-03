'use strict';
const fs=require('fs'),vm=require('vm'),test=require('node:test'),assert=require('node:assert/strict'),identity=require('./marketplaceIdentityState');
const source=fs.readFileSync(require.resolve('./robePostPublishId'),'utf8');
function fixture({phase='awaiting_review',probe=null,decision='unknown',action=false,wizard={ok:true},submittedAt=1000}={}){
 const now=1000+identity.HOLD_MS+identity.PROBE_MIN_AGE_MS+1000;
 let man={accountFlags:{},marketplaceIdentity:{state:'pending',phase,submittedAt,probe},lastRobeSubmission:{listingId:'987654321',confirmedAt:now-1000}},calls=[];
 const clock={now:()=>now};
 const fn=vm.runInNewContext(source.slice(source.indexOf('async function runRobeAutoId('),source.indexOf('async function openIdentityFromVisibleListings('))+';runRobeAutoId',{
  Date:clock,require:name=>{
   if(name==='./isolatedAccountFlow')return {context:()=>({deadlineAt:Infinity})};
   if(name==='./accountSecurityGate')return {assertAllowed:async()=>{}};
   if(name==='./workAuthentication')return {assertAuthenticated:async()=>{}};
   if(name==='./marketplaceIdentityState')return {...identity,rememberProbe:(m,o)=>identity.rememberProbe(m,{...o,now}),confirmClear:(m,o)=>identity.confirmClear(m,{...o,now})};
   if(name==='./marketplaceIdentityProbe')return {read:async()=>({decision,evidence:{source:'exact_seller_card'}})};
   throw Error(name);
  },manifestStore:{read:async()=>man,update:async(_id,fn)=>{man=await fn(man);return man}},
  isDoneToday:async()=>false,takeIdentityTab:async()=>({}),releaseIdentityTab(){},pageHandleState:()=>({ok:true}),logEvt(){},sleep:async()=>{},dismissTurbineUpsell:async()=>{},
  ensureSellingFeed:async()=>{},assertBudget(){},deadlineLeft:()=>60000,BUDGET_TOTAL_MS:900000,WAIT_POST_SETTLE_MS:0,WAIT_STEP_MS:0,TOP_SCAN_ATTEMPTS_AUTO:1,ID_PNG_PATH:'fixture',
  tryOpenActionNeededAtTop:async(_page,o)=>{calls.push(o.mode);return {openedOk:action,scan:{found:action}}},
  runIdDocWithFallback:async()=>{calls.push('wizard');return wizard},clearMarketplacePhoneFlags:async()=>{},markDoneToday:async()=>{identity.submitted(man,{now,day:'2026-12-03'});return '2026-12-03'},
  recordIdFailure:async()=>{},shouldMarkDocError:()=>false,setMarketplaceDocFlag:async()=>{}
 });return {run:()=>fn({page:{},nome:'fixture',titulo:'new listing',city:'A'}),man:()=>man,calls,now};
}
test('first post after 24h records the exact probe and leaves coverage pending',async()=>{
 const f=fixture(),r=await f.run();assert.equal(r.reason,'identity_probe_maturing');assert.equal(f.man().marketplaceIdentity.probe.listingId,'987654321');assert.deepEqual(f.calls,[]);assert(identity.state(f.man()).pending);
});
test('next normal post confirms only a mature probe, never requires an extra 15 minute timer',async()=>{
 const f=fixture({probe:{listingId:'123456789',createdAt:1000+identity.HOLD_MS,title:'older listing'},decision:'clear'});await f.run();assert.equal(identity.state(f.man()).pending,false);assert.deepEqual(f.calls,['today']);
});
test('required identity uses the prior probe even across day boundary then restarts 24h',async()=>{
 const f=fixture({probe:{listingId:'123456789',createdAt:1000+identity.HOLD_MS,title:'older listing'},decision:'required',action:true});await f.run();assert.deepEqual(f.calls,['firstAny','wizard']);assert(identity.state(f.man()).pending);assert.equal(f.man().marketplaceIdentity.submittedAt,f.now);assert.equal(f.man().marketplaceIdentity.probe,null);
});
test('missing evidence preserves the mature probe and never releases coverage or claims cookies/login failed',async()=>{
 const f=fixture({probe:{listingId:'123456789',createdAt:1000+identity.HOLD_MS},decision:'unknown'}),r=await f.run();assert.equal(r.reason,'identity_probe_unconfirmed');assert(identity.state(f.man()).pending);assert.deepEqual(f.calls,[]);assert.equal(f.man().marketplaceIdentity.probe.listingId,'123456789');
 assert.equal(f.man().marketplaceIdentity.lastCheck.decision,'unknown');
});
test('an earlier publication cannot become the recovery probe before the hold expires',async()=>{
 const f=fixture();f.man().lastRobeSubmission.confirmedAt=999;const r=await f.run();assert.equal(r.reason,'identity_probe_unconfirmed');assert.equal(f.man().marketplaceIdentity.probe,null);
});
test('new current action after a clear old probe keeps coverage blocked until the new ID resolves',async()=>{
 const f=fixture({probe:{listingId:'123456789',createdAt:1000+identity.HOLD_MS},decision:'clear',action:true,wizard:{ok:false,error:'timeout'}});await f.run();assert(identity.state(f.man()).pending);assert.equal(f.man().marketplaceIdentity.phase,'action_required');
});
test('verified phone step on an existing document gate returns to probe verification without a false document submission',async()=>{
 const f=fixture({phase:'action_required',action:true,wizard:{ok:true,marketplacePhoneVerified:true}});const r=await f.run();assert.equal(r.phone,true);assert.equal(f.man().marketplaceIdentity.phase,'awaiting_review');assert.equal(f.man().marketplaceIdentity.submittedAt,1000);
});
