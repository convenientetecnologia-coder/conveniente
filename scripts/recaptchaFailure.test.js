'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');

test('a failed post-password reCAPTCHA is held for review instead of becoming CAPTCHA or retrying forever',async()=>{
 const state=require('./accountProvisioningState');
 assert.equal(state.restriction('recaptcha_error'),'recaptcha_error');
 const desired={perfis:{account:{active:true,virtus:'on',provisioningPending:true}}};
 await state.settle([{profileName:'account',ok:false,error:'recaptcha_error'}],{update:async fn=>fn(desired),now:()=>100});
 const p=desired.perfis.account;
 assert.equal(p.provisioningPending,false);assert.equal(p.active,false);assert.equal(p.virtus,'off');
 assert.equal(p.provisioningResult.state,'failed');assert.equal(p.provisioningResult.reason,'recaptcha_error');
 assert.equal(p.provisioningNextAt,0);assert.equal(state.nextCadastro(desired.perfis,1000),null);
});

test('the local account and CT status has a distinct reCAPTCHA error label',()=>{
 const flow=require('./loginFlowState');
 const state=flow.evolve({submittedAt:40,credentialsSubmitted:true},{error:'recaptcha_error'},100);
 assert.equal(state.stage,'recaptcha_error');
 const status=flow.summarize({recaptchaError:true,recaptchaErrorAt:100,recaptchaErrorReason:'captcha_still_there',loginFlow:state});
 assert.equal(status.key,'recaptcha_error');assert.equal(status.label,'reCAPTCHA erro');assert.equal(status.cls,'bad');
});

test('technical reCAPTCHA error does not select an account for CAPTCHA cleanup even with CAPTCHA deletion enabled',()=>{
 const cleanup=require('./dailyTerminalCleanup');
 for(const flags of [{loginRequired:true,loginReason:'recaptcha_error'},{recaptchaError:true},{recaptchaError:true,captchaCheckpoint:true,captchaCheckpointReason:'recaptcha_enterprise'}]){
  assert.equal(cleanup.classifyTerminalDelete(flags,{deleteKinds:{captcha:true}}).delete,false);
 }
 assert.equal(cleanup.classifyTerminalDelete({recaptchaError:true,banned:true},{deleteKinds:{captcha:true,banned:true}}).delete,true);
 assert.equal(cleanup.classifyTerminalDelete({captchaCheckpoint:true},{deleteKinds:{captcha:true}}).delete,true);
});

test('the error closes the automated browser but does not recover a CAPTCHA flag from an old result',()=>{
 assert.equal(require('./terminalAccountPolicy').reason({recaptchaError:true}),'recaptcha_error');
 const want={provisioningResult:{state:'blocked',reason:'captcha_checkpoint',error:'configure_blocked_recaptcha_enterprise',at:100}};
 assert.equal(require('./cadastroConfirmedTerminal').captchaResult(want,{accountFlags:{recaptchaError:true}}),false);
});

test('the actual credential caller preserves a failed reCAPTCHA result without running later login steps',async()=>{
 const source=fs.readFileSync(path.join(__dirname,'pcSessionLogin.js'),'utf8');
 const start=source.indexOf('async function attemptCredentialRelogin('),end=source.indexOf('// Both a cookie-restored',start);
 let laterSteps=0;
 const fn=vm.runInNewContext('('+source.slice(start,end).trim()+')',{
  require:name=>({
   './accountSecurityGate':{assertAllowed:async()=>{}},
   './postLoginWelcome':{advance:async()=>({ok:true})},
   './interactionLease':{assert(){}},
   './browser':{detectLoginRequired:async()=>({loginRequired:true,reason:'login_form'})},
   './authenticatorLoginState':{isReason:()=>false},
   './credentialForm':{submit:async()=>({ok:true,submitted:true,entry:'credentials'})}
  }[name]||require(name)),
  hackedScreen:async()=>false,whatsappScreen:async()=>false,feedOpened:async()=>false,prepareFreshLogin:async()=>{},
  sleep:async()=>{},credentialRejection:async()=>null,badLoginText:async()=>false,
  watchAndSolveLoginCheckbox:async()=>({ok:false,reason:'captcha_still_there'}),
  finishCredentialLogin:async()=>{laterSteps++;return {ok:true}}
 });
 const result=await fn({},'fixture',{login:'fixture',password:'fixture'});
 assert.equal(result.error,'recaptcha_error');assert.equal(result.recaptchaCause,'captcha_still_there');
 assert.equal(result.submitted,true);assert.equal(laterSteps,0);
});

test('the real worker result persists the error and closed intent without a CAPTCHA flag',async()=>{
 const source=fs.readFileSync(path.join(__dirname,'worker.js'),'utf8');
 const start=source.indexOf('async function finishAccountProvisioningResult('),end=source.indexOf('async function prepareCadastroBrowser(',start);
 let manifest={accountFlags:{captchaCheckpoint:true,captchaCheckpointReason:'recaptcha_enterprise',loginRequired:true}};
 const desired={perfis:{account:{active:true,virtus:'on',provisioningPending:true}}};
 const fn=vm.runInNewContext('('+source.slice(start,end).trim()+')',{
  require,Date,manifestStore:{update:async(_,fn)=>{manifest=fn(manifest)}},invalidateAccountFlagsCache(){},
  fileStore:{withDesiredFileLockUpdate:async fn=>fn(desired)},provisionAudit:{append(){}},
  recordLoginFlow:async(_,event)=>{manifest.loginFlow=require('./loginFlowState').evolve(manifest.loginFlow,event,100)},
  readJsonFile:()=>desired,desiredPath:'',clearIdentityFlags:async()=>{},setCaptchaCheckpointFlag:async()=>{throw Error('must_not_mark_captcha')}
 });
 await fn('account',require('./recaptchaFailure').result('captcha_still_there'));
 assert.equal(manifest.accountFlags.recaptchaError,true);assert.equal(manifest.accountFlags.captchaCheckpoint,undefined);
 assert.equal(manifest.loginFlow.stage,'recaptcha_error');assert.equal(desired.perfis.account.active,false);
 assert.equal(desired.perfis.account.provisioningResult.reason,'recaptcha_error');
});

test('manual retry clears the technical error and a successful result can clear the same flag without changing credentials',()=>{
 const failure=require('./recaptchaFailure'),original={password:'fixture',fp:{stable:true},accountFlags:{loginAttemptCount:3,recaptchaError:true,recaptchaErrorReason:'captcha_still_there'}};
 const out=require('./manualAuthRecovery').prepare({active:false},original,200);
 assert.equal(out.manifest.accountFlags.recaptchaError,undefined);assert.equal(out.manifest.password,'fixture');
 assert.equal(out.manifest.fp,original.fp);assert.equal(out.desired.provisioningPending,true);
 assert.equal(failure.clearFlags({recaptchaError:true,banned:true}).banned,true);
 assert.equal(require('./captchaClassification').isCaptcha('recaptcha_error'),false);
});

test('configure and login-remediate return the operational failure before reclassifying the visible challenge',()=>{
 const source=fs.readFileSync(path.join(__dirname,'worker.js'),'utf8');
 const configure=source.slice(source.indexOf('  async configure('),source.indexOf('  async login_remediate('));
 assert.ok(configure.indexOf('recaptchaStageFailed=true;return driven')<configure.indexOf('const lrAfterDrive'));
 assert.ok(configure.includes('!enteredHuman && !recaptchaStageFailed && !isStockProvision'));
 const remediate=source.slice(source.indexOf('  async login_remediate('));
 assert.ok(remediate.indexOf("if(require('./recaptchaFailure').is(driven?.error))return {...driven,steps,closedForRam,pausedVirtus}")<remediate.indexOf("if (driven?.error === 'captcha_after_cookie_continue_password'"));
});

test('an explicitly normal-login-only retry stops at a real challenge and never runs the existing solver',async()=>{
 const source=fs.readFileSync(path.join(__dirname,'pcSessionLogin.js'),'utf8');
 const start=source.indexOf('async function attemptCredentialRelogin('),end=source.indexOf('// Both a cookie-restored',start);
 let challenge=true,solverCalls=0,finalCalls=0;
 const fn=vm.runInNewContext('('+source.slice(start,end).trim()+')',{
  require:name=>({
   './accountSecurityGate':{assertAllowed:async()=>{}},'./postLoginWelcome':{advance:async()=>({ok:true})},
   './interactionLease':{assert(){}},'./browser':{detectLoginRequired:async()=>({loginRequired:true,reason:'login_form'})},
   './authenticatorLoginState':{isReason:()=>false},'./credentialForm':{submit:async()=>({ok:true,submitted:true,entry:'credentials'})},
   './loginChallengeEvidence':{read:async()=>challenge?{control:'checkbox'}:null}
  }[name]||require(name)),
  hackedScreen:async()=>false,whatsappScreen:async()=>false,feedOpened:async()=>false,prepareFreshLogin:async()=>{},
  sleep:async()=>{},credentialRejection:async()=>null,badLoginText:async()=>false,
  watchAndSolveLoginCheckbox:async()=>{solverCalls++;throw Error('must_not_call_solver')},
  finishCredentialLogin:async()=>{finalCalls++;return {ok:true}}
 });
 const blocked=await fn({},'fixture',{login:'fixture',password:'fixture',normalLoginOnly:true});
 assert.equal(blocked.error,'recaptcha_error');assert.equal(blocked.recaptchaCause,'manual_verification_required');
 assert.equal(solverCalls,0);assert.equal(finalCalls,0);
 challenge=false;assert.equal((await fn({},'fixture',{login:'fixture',password:'fixture',normalLoginOnly:true})).ok,true);
 assert.equal(solverCalls,0);assert.equal(finalCalls,1);
});

test('normal-login-only option is forwarded by the fallback and stays disabled for ordinary calls',async()=>{
 for(const mode of [false,true]){
  let received;
  const out=await require('./configureLoginFallback').run({page:{goto:async()=>{}},nome:'fixture',login:'fixture',password:'fixture',normalLoginOnly:mode,begin:async()=>true,attempt:async(_page,_name,options)=>{received=options;return {ok:true,submitted:true}}});
  assert.equal(out.ok,true);assert.equal(received.normalLoginOnly,mode);
 }
});
