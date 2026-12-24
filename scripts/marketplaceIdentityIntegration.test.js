'use strict';
const fs=require('fs'),vm=require('vm'),test=require('node:test'),assert=require('node:assert/strict'),identity=require('./marketplaceIdentityState');
const source=fs.readFileSync(require.resolve('./robePostPublishId'),'utf8');
function fixture({first=true,age=120*60000,phase='awaiting_review',action=false,opened=action,ready=true,scanReason='no_action_banner',wizard={ok:true},hold=false,at='2026-12-03T18:00:00-03:00'}={}){
 const now=Date.parse(at),firstAt=now-age;
 const man={accountFlags:{},marketplaceIdentity:{state:'pending',phase,submittedAt:hold?now-1000:firstAt-identity.HOLD_MS,...(first?{recoveryPost:{at:firstAt}}:{})},lastRobeSubmission:{confirmedAt:now-1000}};
 let current=man,navigations=0;const calls=[],daySP=(ts=now)=>new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Sao_Paulo'}).format(ts),day=daySP();
 const fn=vm.runInNewContext(source.slice(source.indexOf('async function runRobeAutoId('),source.indexOf('async function openIdentityFromVisibleListings('))+';runRobeAutoId',{
  Date:{now:()=>now},require:name=>{
   if(name==='./isolatedAccountFlow')return {context:()=>({deadlineAt:Infinity})};
   if(name==='./accountSecurityGate')return {assertAllowed:async()=>{}};
   if(name==='./workAuthentication')return {assertAuthenticated:async()=>{}};
   if(name==='./identitySellingReadiness')return {wait:async()=>{calls.push('wait_list');return {ready,reason:ready?'loaded':'selling_loading'}}};
   if(name==='./marketplaceIdentityState')return {...identity,state:m=>identity.state(m,now),rememberRecoveryPost:m=>identity.rememberRecoveryPost(m,{now}),readyToRecheck:m=>identity.readyToRecheck(m,now),recoveryPost:m=>identity.recoveryPost(m,now),confirmDateClear:(m,o)=>identity.confirmDateClear(m,{...o,now})};
   throw Error('unexpected module: '+name);
  },manifestStore:{read:async()=>current,update:async(_n,fn)=>{current=await fn(current);return current}},
  isDoneToday:async()=>hold,takeIdentityTab:async()=>({}),releaseIdentityTab(){},pageHandleState:()=>({ok:true}),logEvt(){},sleep:async()=>{},dismissTurbineUpsell:async()=>{},
  ensureSellingFeed:async()=>{navigations++},scrollSellingToTop:async()=>{},classifyListedToday:()=>true,todaySP:daySP,assertBudget(){},deadlineLeft:()=>120000,BUDGET_TOTAL_MS:900000,WAIT_POST_SETTLE_MS:0,WAIT_STEP_MS:0,TOP_SCAN_ATTEMPTS_AUTO:1,ID_PNG_PATH:'fixture',
  tryOpenActionNeededAtTop:async(_page,o)=>{calls.push(o.mode);assert.equal(o.preferTitle,'');return {openedOk:opened,scan:{found:action,listReady:true,reason:action?null:scanReason}}},
  runIdDocWithFallback:async()=>{calls.push('wizard');return wizard},clearMarketplacePhoneFlags:async()=>{},markDoneToday:async()=>{identity.submitted(current,{now,day});return day},
  recordIdFailure:async()=>{},shouldMarkDocError:()=>false,setMarketplaceDocFlag:async()=>{}
 });return {run:()=>fn({page:{},nome:'fixture',titulo:'irrelevant',city:'A'}),man:()=>current,calls,now,navigations:()=>navigations};
}
test('24h hold does not open a browser, scan listings or upload another document',async()=>{
 const f=fixture({hold:true}),r=await f.run();assert.equal(r.reason,'already_done_today');assert.deepEqual(f.calls,[]);
});
test('the first confirmed new post rechecks and clears without a recovery marker or a second post',async()=>{
 const f=fixture({first:false}),r=await f.run();assert.equal(r.reason,'no_action_needed_today');assert.deepEqual(f.calls,['wait_list','today']);assert.equal(f.navigations(),1);assert.equal(identity.state(f.man()).pending,false);
});
test('a loaded seller scan ignores old banners and clears if the new post has no applicable action',async()=>{
 for(const scanReason of ['no_action_banner','action_stale_not_today']){
  const f=fixture({scanReason});await f.run();assert.deepEqual(f.calls,['wait_list','today']);assert.equal(identity.state(f.man()).pending,false);
 }
});
test('a post from yesterday cannot prove recovery in a scan limited to today', async () => {
 const f = fixture({at:'2026-12-03T00:45:00-03:00',scanReason:'action_stale_not_today'});
 f.man().lastRobeSubmission.confirmedAt=Date.parse('2026-12-02T23:59:00-03:00');
 const result = await f.run();
 assert.equal(result.reason, 'identity_wait_new_post');
 assert.equal(f.navigations(), 0);
 assert.equal(identity.state(f.man()).pending, true);
});
test('the next posting finds identity by date, submits it and restarts the 24 hour cooldown',async()=>{
 const f=fixture({action:true});await f.run();assert.deepEqual(f.calls,['wait_list','today','wizard']);assert(identity.state(f.man()).pending);assert.equal(f.man().marketplaceIdentity.submittedAt,f.now);assert.equal(f.man().robeCooldownUntil,f.now+identity.HOLD_MS);
});
test('slow list, ambiguous dates or failed wizard remain pending without claiming a release',async()=>{
 for(const options of [{ready:false},{scanReason:'action_filtered_out'},{action:true,wizard:{ok:false,error:'timeout'}},{action:true,opened:false}]){
  const f=fixture(options);await f.run();assert(identity.state(f.man()).pending);
 }
});
test('a fresh post after the review hold does not wait another 100 minutes',async()=>{
 const f=fixture({age:5*60000});assert.equal((await f.run()).reason,'no_action_needed_today');assert.deepEqual(f.calls,['wait_list','today']);assert.equal(identity.state(f.man()).pending,false);
});
test('an old action_required marker is released by the same loaded new-post check',async()=>{
 const f=fixture({phase:'action_required'});await f.run();assert.deepEqual(f.calls,['wait_list','today']);assert.equal(identity.state(f.man()).pending,false);
});
