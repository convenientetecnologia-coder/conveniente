'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),vm=require('vm'),path=require('path');
const fallback=require('./configureLoginFallback');
test('the last actual confirmation timeout ends cadastro on the same turn and preserves its cause',async()=>{
  const source=fs.readFileSync(path.join(__dirname,'worker.js'),'utf8');
  const start=source.indexOf("          if (driven?.error === 'login_post_submit_timeout'");
  const end=source.indexOf("          if(['password_rejected'",start);
  assert.ok(start>0&&end>start);
  const snippet=source.slice(start,end);
  const state=require('./accountProvisioningState'),flow=require('./loginFlowState');
  for(const used of [1,2,3]){
    const evidence={requestedMs:180000,allowedMs:180000,elapsedMs:180034,lastObservation:'password_form'};
    const events=[],stops=[];
    const run=vm.runInNewContext('(async()=>{'+snippet+'})',{
      driven:{ok:false,submitted:true,error:'login_post_submit_timeout',postSubmitWait:evidence},nome:'fixture',Date,LOGIN_ATTEMPT_MAX:3,
      readLoginAttemptCount:async()=>used,stopLoginAfterBudget:async()=>stops.push(used),
      provisionAudit:{append:e=>events.push(e)},require
    });
    let result;
    try{result=await run()}catch(e){result={ok:false,error:e.message}}
    const desired={perfis:{fixture:{provisioningPending:true}}};
    await state.settle([{...result,profileName:'fixture'}],{update:async fn=>fn(desired),now:()=>9000});
    const profile=desired.perfis.fixture;
    assert.equal(events[0].elapsedMs,180034);
    assert.equal(stops.length,used===3?1:0);
    assert.equal(profile.provisioningPending,used<3);
    if(used===3){
      assert.equal(profile.provisioningResult.error,'login_confirmation_limit_reached');
      assert.equal(state.nextCadastro(desired.perfis,Infinity),null);
      assert.equal(flow.summarize({loginFlow:flow.evolve(null,result)}).key,'confirmation_limit');
    }else assert.equal(profile.provisioningWaitReason,'login_post_submit_timeout');
  }
});
test('an explicit terminal result ends the turn even when a resume handler exists',async()=>{
  let inspections=0,submissions=0;
  const result=await fallback.run({page:{},maxAttempts:3,begin:async()=>true,
    resume:async()=>{inspections++;return null},
    attempt:async()=>{submissions++;return {ok:false,submitted:true,error:'credentials_rejected',terminal:'credentials_rejected'}}});
  assert.equal(result.error,'credentials_rejected');
  assert.equal(submissions,1);
  assert.equal(inspections,1);
});
test('a missing authenticator or required device approval ends automatic cadastro at its first recorded outcome',async()=>{
  const state=require('./accountProvisioningState'),flow=require('./loginFlowState');
  const source=fs.readFileSync(path.join(__dirname,'worker.js'),'utf8');
  const start=source.indexOf("          if (['other_device_no_switch','auth_app_no_secret']");
  const end=source.indexOf("          if(driven?.ok",start);
  assert.ok(start>0&&end>start);
  for (const error of ['auth_app_no_secret','other_device_no_switch']) {
    let inspections=0,submissions=0;
    const driven=await fallback.run({page:{},maxAttempts:3,begin:async()=>true,resume:async()=>{inspections++;return null},
      attempt:async()=>{submissions++;return {ok:false,error,submitted:true}}});
    assert.equal(inspections,1);assert.equal(submissions,1);
    const result=vm.runInNewContext('(()=>{'+source.slice(start,end)+'})()',{driven});
    const desired={perfis:{fixture:{provisioningPending:true}}};
    await state.settle([{...result,profileName:'fixture'}],{update:async fn=>fn(desired)});
    assert.equal(desired.perfis.fixture.provisioningResult.error,error);
    assert.equal(desired.perfis.fixture.provisioningPending,false);
    assert.equal(state.nextCadastro(desired.perfis),null);
    assert.equal(flow.summarize({loginFlow:flow.evolve(null,result)}).key,error==='auth_app_no_secret'?'authenticator_unavailable':'other_device');
  }
});

test('up to three explicit rejections; technical uncertainty never causes repeated credential submissions',async()=>{
 for(const error of ['password_rejected','credentials_rejected','login_result_unconfirmed']){
  let submissions=0;
  const result=await fallback.run({page:{},maxAttempts:3,begin:async()=>true,attempt:async()=>{submissions++;return {ok:false,error,submitted:true}}});
  assert.equal(result.error,error);assert.equal(submissions,error==='login_result_unconfirmed'?1:3);
 }
});
test('remaining persistent budget is respected without replacing rejection with a generic budget result',async()=>{
 let used=2,calls=0;
 const result=await fallback.run({page:{},maxAttempts:3,begin:async()=>used<3?(used++,true):false,attempt:async()=>{calls++;return {ok:false,error:'password_rejected',submitted:true}}});
 assert.equal(calls,1);assert.equal(used,3);assert.equal(result.error,'password_rejected');
});
test('rejected cookies reach one actual credential attempt in the configure handler',async()=>{
 const source=fs.readFileSync(path.join(__dirname,'worker.js'),'utf8'),start=source.indexOf("          const driven = await require('./configureLoginFallback')"),end=source.indexOf('          if (driven && driven.terminal)',start);
 assert.ok(start>0&&end>start);const calls=[];
 const result=await vm.runInNewContext('(async()=>{'+source.slice(start,end)+';return driven})()',{
  require:name=>name==='./configureLoginFallback'?{run:args=>fallback.run({...args,attempt:async()=>{calls.push('password');return {ok:true}}})}:require(name),
  continuedPasswordSubmitted:false,normalLoginOnly:false,browserHelper:{detectLoginRequired:async()=>({loginRequired:true,reason:'login_form'})},rr:'login_form',workPage:{goto:async()=>calls.push('messages')},nome:'fixture',login2:'fixture',password2:'fixture',ctrl:{browser:{__ctCadastroProxy:{assertHealthy(){calls.push('healthy')},noteStage(){}}}},
  recordLoginFlow:async()=>{},refundLoginAttemptCount:async()=>{},readLoginAttemptCount:async()=>0,LOGIN_ATTEMPT_MAX:2,bumpLoginAttemptCount:async()=>{calls.push('budget');return 1},stopLoginAfterBudget:async()=>{throw Error('unexpected')},provisionAudit:{append(){}},Date,Error
 });
 assert.equal(result.ok,true);assert.deepEqual(calls.filter(c=>c!=='healthy'),['budget','password','messages']);
});
test('budget, transport loss and rejected credentials cannot navigate or claim login',async()=>{
 let attempts=0,navigations=0;const opts={page:{goto:async()=>navigations++},begin:async()=>false,attempt:async()=>{attempts++;return {ok:true}}};
 assert.equal((await fallback.run(opts)).error,'login_attempt_budget');assert.equal(attempts,0);
 const refused=await fallback.run({...opts,begin:async()=>true,attempt:async()=>({ok:false,error:'login_not_accepted'})});assert.equal(refused.ok,false);assert.equal(navigations,0);
 await assert.rejects(fallback.run({...opts,assertHealthy:()=>{throw Error('cadastro_proxy_transport_unhealthy')}}),/transport_unhealthy/);assert.equal(attempts,0);
});
test('only ordinary authentication surfaces enter automatic proxy remediation',()=>{
 for(const reason of ['login_form','login_wall','aymh_continue','two_factor','two_step','2fa'])assert.equal(fallback.canRemediate(reason),true);
 for(const reason of ['hacked_review','checkpoint','captcha','identity_required','probe_failed',''])assert.equal(fallback.canRemediate(reason),false);
});
test('proxy health queues ordinary login recovery; it does not execute it inside the leased visit',async()=>{
 const source=fs.readFileSync(path.join(__dirname,'worker.js'),'utf8').replace(/\r\n/g,'\n'),start=source.indexOf('function proxyHealthCheckFor('),end=source.indexOf('\nfunction startVirtusByEngine(',start);assert.ok(start>0&&end>start);
 for(const reason of ['login_form','hacked_review']){let queued=0;
  const factory=vm.runInNewContext(source.slice(start,end)+'\nproxyHealthCheckFor',{require:n=>n==='./virtusOnlineHealth'?{check:async()=>({ok:false,state:'login',reason})}:n==='./proxyHealthFlags'?require(n):fallback,manifestStore:{update:async(_n,f)=>f({})},invalidateAccountFlagsCache(){},queueAutoLoginRemediate(){queued++},Date});
  const fn=factory({__ctVirtusProxy:{}},'fixture');
  assert.equal((await fn({})).ok,false);assert.equal(queued,reason==='login_form'?1:0);
 }
});
test('technical errors never persist login or rejected-credential flags in the real setters',async()=>{
 const source=fs.readFileSync(path.join(__dirname,'worker.js'),'utf8');let writes=0;
 for(const name of ['setLoginRequiredFlag','setLoginRemediateFailedFlag']){
  const start=source.indexOf('async function '+name+'('),end=source.indexOf('\nasync function ',start+1);
  const fn=vm.runInNewContext(source.slice(start,end)+'\n'+name,{require:n=>require(n),manifestStore:{update:async()=>writes++},refuseOutsideCadastroMark:()=>false,Date});
  for(const reason of ['cadastro_ui_ready_timeout','cadastro_proxy_transport_unhealthy','pc_login_navigation_failed:detached Frame'])await fn('fixture',{reason});
 }
 assert.equal(writes,0);
});

test('trust-device continuation does not spend a password attempt and still enters final verification target',async()=>{
 let attempts=0,opened=0;const result=await fallback.run({page:{goto:async()=>opened++},resume:async()=>({ok:true,via:'trust_device_resume'}),begin:async()=>{attempts++;return true}});assert.equal(result.ok,true);assert.equal(attempts,0);assert.equal(opened,1);
 const blocked=await fallback.run({page:{},resume:async()=>({ok:false,terminal:'trust_device',error:'trust_device_unconfirmed'}),begin:async()=>{attempts++;return true}});assert.equal(blocked.ok,false);assert.equal(attempts,0);
});

test('trust screen appearing after password submission gets resumed before returning failure',async()=>{let checks=0;const result=await fallback.run({page:{goto:async()=>{}},begin:async()=>true,resume:async()=>++checks===1?null:{ok:true,via:'trust_device_resume'},attempt:async()=>({ok:false,error:'login_not_accepted'})});assert.equal(result.ok,true);assert.equal(checks,2)});

test('cadastro records actual submission and refunds only failures before submission',async()=>{
 for(const submitted of [false,true]){let refunded=0,reported=0;const result=await fallback.run({page:{},begin:async()=>true,refund:async()=>refunded++,onProgress:async e=>{if(e.submitted)reported++},attempt:async(p,n,o)=>{if(submitted)await o.onProgress({stage:'verifying',submitted:true});return{ok:false,error:submitted?'password_rejected':'login_input_not_ready'}}});assert.equal(result.ok,false);assert.equal(refunded,submitted?0:1);assert.equal(reported,submitted?1:0)}
 let refunds=0;await assert.rejects(fallback.run({page:{},begin:async()=>true,refund:async()=>refunds++,attempt:async()=>{throw Error('connection lost')}}),/connection lost/);assert.equal(refunds,1);
});
