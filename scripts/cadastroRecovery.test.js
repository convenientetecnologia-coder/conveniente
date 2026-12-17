'use strict';
require('node:test')('old form-not-found verdict is recoverable without clearing password budget',()=>{
 const assert=require('node:assert/strict'),{eligible}=require('./cadastroRecovery');
 const want={provisioningResult:{state:'blocked',error:'login_form_not_found'}};
 const manifest={stockAccountId:42,login:'fixture',password:'fixture',accountFlags:{loginAttemptCount:1}};
 assert.equal(eligible(want,manifest),true);assert.equal(eligible(want,{...manifest,accountFlags:{loginAttemptCount:3}}),false);
});
const test=require('node:test'),assert=require('node:assert/strict'),{eligible,recover}=require('./cadastroRecovery');

test('new technical failure after version four can requeue once without clearing the actual submission count',async()=>{
 const m={stockAccountId:42,login:'fixture',password:'fixture',loginFlow:{at:200,error:'carrier_unavailable'},accountFlags:{loginAttemptCount:2}};
 let d={perfis:{a:{credentialRecoveryVersion:4,provisioningResult:{state:'blocked',error:'still_login_required:aymh_continue',at:100}}}};
 assert.deepEqual(await recover({snapshot:structuredClone(d),read:async()=>m,update:async f=>{d=f(d)},now:()=>300}),['a']);
 assert.equal(d.perfis.a.credentialRecoveryFlowAt,200);assert.equal(m.accountFlags.loginAttemptCount,2);
 d.perfis.a.provisioningPending=false;d.perfis.a.provisioningResult={state:'blocked',error:'still_login_required:aymh_continue',at:100};
 assert.equal(eligible(d.perfis.a,m),false);
 assert.equal(eligible({...d.perfis.a,credentialRecoveryFlowAt:0},{...m,accountFlags:{loginAttemptCount:3}}),false);
});
const manifest={login:'fixture',password:'fixture',cookies:[{name:'c_user',value:'123'},{name:'xs',value:'fixture'}],accountFlags:{loginAttemptCount:0}};

test('legacy two-attempt budget flag without cadastro result can use the third allowed submission',()=>{
 const m={...manifest,accountFlags:{loginRequired:true,loginRemediateFailed:true,loginRemediateFailedReason:'login_attempt_budget',loginAttemptCount:2}};
 assert.equal(eligible({credentialRecoveryVersion:4},m),true);
 assert.equal(eligible({credentialRecoveryVersion:5},m),false);
 assert.equal(eligible({credentialRecoveryVersion:4},{...m,accountFlags:{...m.accountFlags,loginAttemptCount:3}}),false);
});

test('rollout revisits old continue and Messenger blocks once, preserving the three-submit boundary',()=>{
 for(const error of ['still_login_required:aymh_continue','still_login_required:messenger_page_not_available','login_attempt_budget']){
  const w={credentialRecoveryVersion:4,provisioningResult:{state:'blocked',error}};
  assert.equal(eligible(w,{...manifest,accountFlags:{loginAttemptCount:2}}),true);
  assert.equal(eligible({...w,credentialRecoveryVersion:5},manifest),false);
  assert.equal(eligible(w,{...manifest,accountFlags:{loginAttemptCount:3}}),false);
 }
 assert.equal(eligible({credentialRecoveryVersion:4,provisioningResult:{state:'blocked',error:'still_login_required:login_form'}},{...manifest,loginFlow:{stage:'password_rejected'}}),false);
});
const want={active:false,provisioningResult:{state:'blocked',error:'still_login_required:login_form',at:1}};
test('old unattempted cookie-only block is queued once, preserving evidence and requiring verification',async()=>{
 let desired={perfis:{a:structuredClone(want)}};const opts={snapshot:structuredClone(desired),read:async()=>manifest,update:async f=>{desired=f(desired)},now:()=>100};
 assert.deepEqual(await recover(opts),['a']);assert.equal(desired.perfis.a.provisioningPending,true);assert.equal(desired.perfis.a.active,false);assert.equal(desired.perfis.a.virtus,'off');assert.deepEqual(desired.perfis.a.credentialRecoveryPreviousResult,want.provisioningResult);
 desired.perfis.a.provisioningPending=false;desired.perfis.a.provisioningResult=want.provisioningResult;
 assert.deepEqual(await recover({...opts,snapshot:structuredClone(desired)}),[]);
});
test('real attempted login, restrictions, missing credentials, human hold and foreign shards are preserved',async()=>{
 assert.equal(eligible(want,{...manifest,accountFlags:{loginAttemptCount:3}}),false);
 for(const flag of ['captchaCheckpoint','idVirtus','banned','twoFactor','whatsappConfirm'])assert.equal(eligible(want,{...manifest,accountFlags:{[flag]:true}}),false);
 assert.equal(eligible({...want,humanHold:true},manifest),false);assert.equal(eligible(want,{...manifest,cookies:[]}),false);
 assert.equal(eligible({...want,provisioningResult:{state:'blocked',error:'configure_blocked_checkpoint_captcha'}},manifest),false);
 assert.deepEqual(await recover({snapshot:{perfis:{a:want}},allow:()=>false,read:async()=>{throw Error('wrong shard')},update:()=>{throw Error('unexpected')}}),[]);
});
test('concurrent newer result is never overwritten by recovery',async()=>{
 const desired={perfis:{a:{...want,provisioningResult:{...want.provisioningResult,at:2}}}};
 assert.deepEqual(await recover({snapshot:{perfis:{a:want}},read:async()=>manifest,update:async f=>f(desired)}),[]);assert.equal(desired.perfis.a.provisioningResult.at,2);
});
test('one unreadable manifest cannot prevent the remaining accounts from recovering',async()=>{
 let desired={perfis:{bad:structuredClone(want),good:structuredClone(want)}};
 const result=await recover({snapshot:structuredClone(desired),read:async n=>{if(n==='bad')throw Error('invalid json');return manifest},update:async f=>{desired=f(desired)}});
 assert.deepEqual(result,['good']);assert.equal(desired.perfis.bad.provisioningResult.state,'blocked');
});
test('rejected cookie jar requires a known identity or assigned-stock reference',()=>{
 assert.equal(eligible(want,{login:'123456789012345',password:'fixture',cookies:[],sessionRejected:true}),false);
 assert.equal(eligible(want,{stockAccountId:42,login:'phone',password:'fixture',cookies:[],sessionRejected:true}),true);
 assert.equal(eligible(want,{login:'fixture@example.test',password:'fixture',cookies:[]}),false);
});
test('version three permits the remaining budget once, without resetting real password attempts',()=>{
 const old={...want,credentialRecoveryVersion:1,provisioningResult:{state:'failed',error:'fetch failed'}};
 assert.equal(eligible(old,manifest),true);assert.equal(eligible({...old,credentialRecoveryVersion:3},manifest),true);assert.equal(eligible({...old,credentialRecoveryVersion:5},manifest),false);
 assert.equal(eligible(old,{...manifest,accountFlags:{loginAttemptCount:3}}),false);
 assert.equal(eligible({...want,credentialRecoveryVersion:2},manifest),true);
});

test('technical anti-loop failures without a provisioning result get one bounded recovery; restrictions do not',async()=>{
 const m={...manifest,stockAccountId:42,accountFlags:{loginRequired:true,loginReason:'aymh_continue',loginRemediateFailed:true,loginRemediateFailedReason:'kill_guard_until',loginAttemptCount:0}};
 let d={perfis:{a:{active:false,credentialRecoveryVersion:3}}};const opts={read:async()=>m,update:async f=>{d=f(d)}};
 assert.deepEqual(await recover({...opts,snapshot:structuredClone(d)}),['a']);assert.equal(d.perfis.a.credentialRecoveryVersion,5);assert.equal(d.perfis.a.provisioningPending,true);assert.equal(d.perfis.a.credentialRecoveryPreviousResult.error,'kill_guard_until');
 assert.equal(eligible({active:false},{...m,accountFlags:{...m.accountFlags,loginReason:'checkpoint_captcha',captchaCheckpoint:true}}),false);
 assert.equal(eligible({active:false},{...m,accountFlags:{...m.accountFlags,loginAttemptCount:3}}),false);
});

test('ambiguous old checkpoint is inspected once by the new settling flow, without retrying confirmed challenges',async()=>{
 const m={...manifest,stockAccountId:42};
 let d={perfis:{a:{credentialRecoveryVersion:5,provisioningResult:{state:'blocked',reason:'captcha_checkpoint',error:'configure_blocked_url_checkpoint',at:100}}}};
 assert.deepEqual(await recover({snapshot:structuredClone(d),read:async()=>m,update:async f=>{d=f(d)},now:()=>200}),['a']);
 assert.equal(d.perfis.a.checkpointRecoveryVersion,1);
 d.perfis.a.provisioningPending=false;d.perfis.a.provisioningResult=d.perfis.a.credentialRecoveryPreviousResult;
 assert.equal(eligible(d.perfis.a,m),false);
 assert.equal(eligible({...d.perfis.a,checkpointRecoveryVersion:0},{...m,accountFlags:{accountCodeEmail:true}}),false);
 assert.equal(eligible({...want,provisioningResult:{state:'blocked',error:'configure_blocked_checkpoint_captcha'}},m),false);
});

test('a fresh interrupted relogin without an old cadastro result gets recovery without erasing its real submission budget',async()=>{
 const m={...manifest,stockAccountId:42,loginFlow:{at:200,stage:'incomplete',error:'configure_virtus_stop_timeout'},accountFlags:{loginRequired:true,loginReason:'hacked_review',loginAttemptCount:1,loginRemediateFailed:true,loginRemediateFailedReason:'login_remediate_failed'}};
 let d={perfis:{a:{active:true,credentialRecoveryVersion:5}}};
 assert.deepEqual(await recover({snapshot:structuredClone(d),read:async()=>m,update:async f=>{d=f(d)},now:()=>300}),['a']);
 assert.equal(m.accountFlags.loginAttemptCount,1);
 assert.equal(d.perfis.a.credentialRecoveryPreviousResult.error,'configure_virtus_stop_timeout');
 d.perfis.a.provisioningPending=false;
 assert.equal(eligible(d.perfis.a,m),false);
 assert.equal(eligible({credentialRecoveryVersion:5},{...m,accountFlags:{...m.accountFlags,accountCodeEmail:true}}),false);
});

test('HTML/proxy failures exhausted by the old classifier get exactly one recovery with the real password budget preserved',async()=>{
 const m={...manifest,stockAccountId:42,accountFlags:{loginAttemptCount:1},loginFlow:{at:100,error:'prove_timeout:http_headers',stage:'incomplete'}};
 let d={perfis:{a:{credentialRecoveryVersion:5,provisioningResult:{state:'failed',error:'prove_timeout:http_headers',at:100}}}};const old=structuredClone(d.perfis.a.provisioningResult);
 assert.deepEqual(await recover({snapshot:structuredClone(d),read:async()=>m,update:async f=>{d=f(d)},now:()=>200}),['a']);assert.equal(d.perfis.a.cadastroTransportRecoveryVersion,1);assert.deepEqual(d.perfis.a.credentialRecoveryPreviousResult,old);assert.equal(m.accountFlags.loginAttemptCount,1);
 d.perfis.a.provisioningPending=false;d.perfis.a.provisioningResult=old;assert.equal(eligible(d.perfis.a,m),false);
 assert.equal(eligible({...d.perfis.a,cadastroTransportRecoveryVersion:0},{...m,accountFlags:{loginAttemptCount:3}}),false);
});

test('a waiting admission interrupted by a worker restart resumes once; a current live wait never duplicates',async()=>{
 const m={...manifest,stockAccountId:42,loginFlow:{at:100,stage:'waiting_proxy'},accountFlags:{loginRequired:true}};
 let d={perfis:{a:{active:false,credentialRecoveryVersion:5}}};
 assert.equal(eligible(d.perfis.a,m,{bootAt:99}),false);
 assert.deepEqual(await recover({snapshot:structuredClone(d),read:async()=>m,update:async f=>{d=f(d)},bootAt:150,now:()=>200}),['a']);assert.equal(d.perfis.a.cadastroAdmissionRecoveryAt,100);
 d.perfis.a.provisioningPending=false;assert.equal(eligible(d.perfis.a,m,{bootAt:150}),false);
 assert.equal(eligible({active:false},{...m,accountFlags:{captchaCheckpoint:true}},{bootAt:150}),false);
});
require('node:test')('startup recovery leaves terminal authentication decisions pending manual review even with older technical flags',()=>{
 const assert=require('node:assert/strict'),{eligible}=require('./cadastroRecovery');
 for(const error of ['auth_app_no_secret','other_device_no_switch','login_confirmation_limit_reached']){
  const want={provisioningResult:{state:'blocked',reason:'login_required',error,at:100}};
  const man={stockAccountId:1,login:'fixture',password:'fixture',accountFlags:{loginRequired:true},loginFlow:{at:200,error:'login_post_submit_timeout'}};
  assert.equal(eligible(want,man),false);
 }
});
