'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const state = require('./authenticatorLoginState');

test('2FA can never select a terminal deletion, including saved cleanup configurations', () => {
  const cleanup = require('./dailyTerminalCleanup');
  for (const flags of [{twoFactor:true}, {loginRequired:true,loginReason:'two_factor'}, {loginRequired:true,loginReason:'2fa'}]) {
    assert.equal(cleanup.classifyTerminalDelete(flags, {deleteKinds:{two_factor:true,captcha:true,banned:true}}).delete, false);
    assert.equal(require('./terminalAccountPolicy').reason(flags), null);
  }
  assert.equal(cleanup.classifyTerminalDelete({twoFactor:true,captchaCheckpoint:true}).category,'captcha');
  assert.equal(cleanup.classifyTerminalDelete({twoFactor:true,banned:true}).category,'banned');
});

test('legacy automatic 2FA stop gets one cadastro retry, retaining real password attempts and previous evidence', async () => {
  let man = {login:'fixture',password:'fixture',twoFa:'fixture',accountFlags:{twoFactor:true,twoFactorAt:10,twoFactorReason:'two_factor',loginAttemptCount:1}};
  const old = {state:'blocked',reason:'two_factor',error:'configure_blocked_two_factor'};
  let desired = {perfis:{a:{active:false,virtus:'off',provisioningResult:old}}};
  const opts = {read:async()=>man,write:async(n,f)=>{man=f(man)},update:async f=>{desired=f(desired)},now:()=>100};
  assert.deepEqual(await state.recoverLegacy({...opts,snapshot:structuredClone(desired)}),['a']);
  assert.equal(man.accountFlags.twoFactor,undefined);assert.equal(man.accountFlags.loginRequired,true);assert.equal(man.accountFlags.loginAttemptCount,1);
  assert.equal(desired.perfis.a.active,false);assert.equal(desired.perfis.a.virtus,'off');assert.equal(desired.perfis.a.provisioningPending,true);assert.deepEqual(desired.perfis.a.authenticatorPreviousResult,old);
  desired.perfis.a.provisioningPending=false;
  assert.deepEqual(await state.recoverLegacy({...opts,snapshot:structuredClone(desired)}),[]);
});

test('legacy recovery respects human ownership, real restrictions and exhausted password budget', () => {
  const man={login:'fixture',password:'fixture',accountFlags:{twoFactor:true}};
  assert.equal(state.legacyEligible({humanHold:true},man),false);
  for(const flag of ['banned','captchaCheckpoint','accountCodeEmail','passwordChangeRequired','marketplaceDisabled','identityRequired']) {
    assert.equal(state.legacyEligible({}, {...man,accountFlags:{...man.accountFlags,[flag]:true}}),false);
  }
  assert.equal(state.legacyEligible({}, {...man,accountFlags:{...man.accountFlags,loginAttemptCount:3}}),false);
  assert.equal(state.legacyEligible({}, {...man,password:''}),false);
});

test('the worker routes an authenticator challenge to login without terminal closure or a working claim',async()=>{
 const fs=require('node:fs'),vm=require('node:vm'),source=fs.readFileSync(require.resolve('./worker'),'utf8');
 const start=source.indexOf('async function routeAuthenticatorLogin('),end=source.indexOf('\nasync function ',start+1);
 let man={accountFlags:{}},queued=0;const meta={a:{twoFactor:true,whyNotOpen:'two_factor_human_hold'}};
 const fn=vm.runInNewContext('('+source.slice(start,end)+')',{require,refuseOutsideCadastroMark:()=>false,manifestStore:{update:async(n,f)=>{man=f(man)}},invalidateAccountFlagsCache(){},robeMeta:meta,setLoginRequiredFlag:async()=>{},queueAutoLoginRemediate:()=>{queued++;return true},provisionAudit:{append(){}},Date,String});
 const result=await fn('a');assert.equal(result.ok,false);assert.equal(queued,1);assert.equal(man.accountFlags.twoFactor,undefined);assert.equal(man.accountFlags.loginRequired,true);assert.equal(meta.a.twoFactor,undefined);
});
