'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(require.resolve('./pcSessionLogin'),'utf8');
function driver({authenticatedAt=120000,reject=null,security=null,twoFactor=false,authError=null,trustAt=null}={}){
 let at=0,submitted=0,saved=0,prepared=0,trustClicks=0;const completion=require('./loginCompletion');
 const allowed=async()=>{if(security&&at>=security.at)throw Error('account_security:'+security.reason)};
 const modules={
  './browser':{detectLoginRequired:async()=>({loginRequired:twoFactor,reason:twoFactor?'two_factor':'login_form'})},
  './provisionAudit':{append(){}},
  './postLoginWelcome':{advance:async()=>({ok:true,skipped:true})},
  './credentialForm':{submit:async()=>{submitted++;return {ok:true,entry:'continue',submitted:true}}},
  './accountSecurityGate':{assertAllowed:allowed},
  './loginCompletion':{wait:options=>completion.wait({...options,clock:()=>at,sleep:async ms=>at+=ms})},
  './funCaptchaPage.js':{watchAndSolveFunCaptcha:async()=>({ok:true})},
 };
 const start=source.indexOf('async function attemptCredentialRelogin('),end=source.indexOf('\nmodule.exports',start);
 const context={require:n=>modules[n]||require(n),prepareFreshLogin:async()=>prepared++,sleep:async ms=>at+=ms,feedOpened:async()=>at>=authenticatedAt&&(trustAt===null||trustClicks>0),
  hackedScreen:async()=>false,whatsappScreen:async()=>false,badLoginText:async()=>false,
  watchAndSolveLoginCheckbox:async()=>({ok:true}),waitForLoginImageCaptcha:async()=>null,
  leaveOtherDeviceApproval:async()=>({ok:true}),passAuthenticatorCode:async()=>({ok:!authError,asked:twoFactor,codeSubmitted:twoFactor&&!authError,error:authError}),clickTrustThisDevice:async()=>{if(trustAt!==null&&at>=trustAt&&!trustClicks){trustClicks++;return {seen:true,clicked:true,left:true}}return {seen:false,clicked:false}},
  blockedSaveUrl:()=>false,pageUrl:()=>'',loginFormStillVisible:async()=>false,humanConfirmScreen:async()=>false,
  credentialRejection:async()=>reject,persistFreshSessionCookies:async()=>{saved++;return {ok:true}},String,Date};
 const run=vm.runInNewContext(source.slice(start,end)+'\nattemptCredentialRelogin',context);
 return {run:()=>run({},'fixture',{login:'fixture',password:'fixture'}),get at(){return at},get submitted(){return submitted},get saved(){return saved},get prepared(){return prepared},get trustClicks(){return trustClicks}};
}
test('the real credential driver saves cookies only after late authentication, without a second submit',async()=>{
 const f=driver();const result=await f.run();assert.equal(result.ok,true);assert.equal(f.submitted,1);assert.equal(f.saved,1);assert.equal(f.prepared,1);assert.ok(f.at>=122000);
});
test('a restored authenticator challenge submits no password and still requires a confirmed session',async()=>{
 for(const authenticatedAt of [120000,Infinity]){const f=driver({twoFactor:true,authenticatedAt}),result=await f.run();assert.equal(f.submitted,0);assert.equal(f.prepared,0);assert.equal(result.ok,authenticatedAt!==Infinity);assert.equal(f.saved,authenticatedAt===Infinity?0:1);if(result.ok)assert.equal(result.twoFactorVerified,true)}
 const missing=driver({twoFactor:true,authError:'auth_app_no_secret'}),result=await missing.run();assert.equal(result.ok,false);assert.equal(result.error,'auth_app_no_secret');assert.equal(missing.submitted,0);assert.equal(missing.saved,0);
});
test('the real driver preserves explicit rejection and does not save an unverified session',async()=>{
 for(const options of [{reject:'password_rejected'},{authenticatedAt:Infinity}]){
  const f=driver(options),result=await f.run();assert.equal(result.ok,false);assert.equal(f.submitted,1);assert.equal(f.saved,0);
  assert.equal(result.error,options.reject||'login_result_unconfirmed');
 }
});
test('a security screen arriving during the final wait is not a login failure or cookie success',async()=>{
 const f=driver({security:{at:5000,reason:'account_code_email'}});await assert.rejects(f.run(),/account_security:account_code_email/);assert.equal(f.submitted,1);assert.equal(f.saved,0);
});

test('a late trust prompt is completed in the same login without resubmitting credentials',async()=>{
 const f=driver({authenticatedAt:41000,trustAt:40000,twoFactor:true});
 const result=await f.run();assert.equal(result.ok,true);assert.equal(f.trustClicks,1);assert.equal(f.submitted,0);assert.equal(f.saved,1);assert.ok(f.at>=43000);
});
