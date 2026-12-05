'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(require.resolve('./pcSessionLogin'),'utf8');
function driver({authenticatedAt=120000,reject=null,security=null}={}){
 let at=0,submitted=0,saved=0;const completion=require('./loginCompletion');
 const allowed=async()=>{if(security&&at>=security.at)throw Error('account_security:'+security.reason)};
 const modules={
  './postLoginWelcome':{advance:async()=>({ok:true,skipped:true})},
  './credentialForm':{submit:async()=>{submitted++;return {ok:true,entry:'continue',submitted:true}}},
  './accountSecurityGate':{assertAllowed:allowed},
  './loginCompletion':{wait:options=>completion.wait({...options,clock:()=>at,sleep:async ms=>at+=ms})},
  './funCaptchaPage.js':{watchAndSolveFunCaptcha:async()=>({ok:true})},
 };
 const start=source.indexOf('async function attemptCredentialRelogin('),end=source.indexOf('\nmodule.exports',start);
 const context={require:n=>modules[n]||require(n),sleep:async ms=>at+=ms,feedOpened:async()=>at>=authenticatedAt,
  hackedScreen:async()=>false,whatsappScreen:async()=>false,badLoginText:async()=>false,
  watchAndSolveLoginCheckbox:async()=>({ok:true}),waitForLoginImageCaptcha:async()=>null,
  leaveOtherDeviceApproval:async()=>({ok:true}),passAuthenticatorCode:async()=>({ok:true}),clickTrustThisDevice:async()=>({clicked:false}),
  blockedSaveUrl:()=>false,pageUrl:()=>'',loginFormStillVisible:async()=>false,humanConfirmScreen:async()=>false,
  credentialRejection:async()=>reject,persistFreshSessionCookies:async()=>{saved++;return {ok:true}},String,Date};
 const run=vm.runInNewContext('('+source.slice(start,end)+')',context);
 return {run:()=>run({},'fixture',{login:'fixture',password:'fixture'}),get at(){return at},get submitted(){return submitted},get saved(){return saved}};
}
test('the real credential driver saves cookies only after late authentication, without a second submit',async()=>{
 const f=driver();const result=await f.run();assert.equal(result.ok,true);assert.equal(f.submitted,1);assert.equal(f.saved,1);assert.ok(f.at>=122000);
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
