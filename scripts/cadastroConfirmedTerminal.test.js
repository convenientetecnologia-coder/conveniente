'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{captchaResult}=require('./cadastroConfirmedTerminal');
test('only the explicit concluded captcha verdict is recovered, never a URL or technical error',()=>{
 const w=error=>({provisioningResult:{state:'blocked',reason:'captcha_checkpoint',error,at:1000}});
 for(const e of ['captcha_checkpoint','checkpoint_captcha','captcha_after_cookie_continue_password','configure_blocked_checkpoint_captcha','configure_blocked_captcha_persona','configure_blocked_recaptcha_enterprise','configure_blocked_captcha_checkpoint'])assert.equal(captchaResult(w(e),{}),true);
 for(const e of ['configure_blocked_url_checkpoint','configure_blocked_hacked_review','supervisor_denied:unknown','cookie_session_unconfirmed'])assert.equal(captchaResult(w(e),{}),false);
 assert.equal(captchaResult(w('checkpoint_captcha'),{accountFlags:{captchaCheckpoint:true}}),false);
 for(const key of ['accountCodeEmail','accountCodePhone','accountCodeWhatsapp','whatsappConfirm','passwordChangeRequired'])assert.equal(captchaResult(w('checkpoint_captcha'),{accountFlags:{[key]:true}}),false);
 assert.equal(captchaResult(w('checkpoint_captcha'),{loginFlow:{verifiedAt:2000}}),false);
 assert.equal(captchaResult(w('checkpoint_captcha'),{authenticatedAt:2000}),false);
 assert.equal(captchaResult({provisioningResult:{state:'failed',reason:'captcha_checkpoint',error:'checkpoint_captcha',at:1000}},{}),false);
});

const legacyWhatsapp=()=>({
 want:{active:false,virtus:'off',provisioningPending:false,provisioningResult:{state:'blocked',reason:'whatsapp_confirm',error:'still_login_required:whatsapp_confirm',at:1000}},
 manifest:{stockAccountId:42,loginFlow:{stage:'incomplete',error:'still_login_required:whatsapp_confirm',at:990,credentialsSubmitted:true,submittedAt:900},accountFlags:{}}
});
test('an explicit completed legacy WhatsApp verdict restores the existing account-code flag and preserves its history',()=>{
 const terminal=require('./cadastroConfirmedTerminal'),{want,manifest}=legacyWhatsapp();
 const evidence=terminal.whatsappResult(want,manifest);assert.deepEqual(evidence,{at:1000,reason:'still_login_required:whatsapp_confirm'});
 const out=terminal.markWhatsapp(manifest,{...evidence,source:'legacy_terminal_result'},2000);
 assert.equal(out.accountFlags.whatsappConfirm,true);assert.equal(out.accountFlags.whatsappConfirmAt,1000);
 assert.equal(out.accountFlags.whatsappConfirmReason,'still_login_required:whatsapp_confirm');
 assert.equal(out.loginFlow,manifest.loginFlow);assert.equal(out.stockAccountId,42);
 assert.equal(out.accountFlags.accountCodePhone,undefined);assert.equal(out.accountFlags.accountCodeWhatsapp,undefined);assert.equal(out.accountFlags.accountCodeEmail,undefined);
 assert.equal(out.accountCodeConfirmation.recordedAt,2000);
 assert.equal(require('./loginFlowState').summarize({...out.accountFlags,loginFlow:out.loginFlow}),null);
 assert.deepEqual(require('./dailyTerminalCleanup').classifyTerminalDelete(out.accountFlags,{deleteKinds:{account_code:true}}),{delete:true,category:'account_code',detail:'phone_whatsapp_or_email'});
 assert.equal(require('./dailyTerminalCleanup').classifyTerminalDelete(out.accountFlags,{deleteKinds:{account_code:false}}).delete,false);
 assert.equal(terminal.whatsappResult(want,out),null);
});
test('legacy recovery rejects URL guesses, generic errors, newer authentication, active work and new login rounds',()=>{
 const {whatsappResult}=require('./cadastroConfirmedTerminal');
 for(const error of ['url_checkpoint','login_form','login_not_completed','recaptcha_error','whatsapp mentioned in chat']){
  const {want,manifest}=legacyWhatsapp();want.provisioningResult.error=error;manifest.loginFlow.error=error;assert.equal(whatsappResult(want,manifest),null);
 }
 for(const patch of [{authenticatedAt:1100},{authenticatedAt:1000},{loginFlow:{stage:'verified',verifiedAt:1100}},{loginFlow:{stage:'queued',at:1100}}]){
  const {want,manifest}=legacyWhatsapp();assert.equal(whatsappResult(want,{...manifest,...patch}),null);
 }
 for(const patch of [{active:true},{humanHold:true},{manualHuman:{source:'operator'}},{provisioningPending:true},{provisioningResult:{state:'failed',reason:'whatsapp_confirm',error:'whatsapp_confirm',at:1000}}]){
  const {want,manifest}=legacyWhatsapp();assert.equal(whatsappResult({...want,...patch},manifest),null);
 }
 for(const patch of [{credentialsSubmitted:false},{submittedAt:0},{submittedAt:1001},{at:0},{at:1100},{error:'login_post_submit_timeout'}]){
  const {want,manifest}=legacyWhatsapp();assert.equal(whatsappResult(want,{...manifest,loginFlow:{...manifest.loginFlow,...patch}}),null);
 }
 for(const key of ['whatsappConfirm','accountCodeEmail','accountCodePhone','accountCodeWhatsapp','passwordChangeRequired','captchaCheckpoint','recaptchaError','banned','marketplaceDisabled','idVirtus','identityRequired','identitySubmitted','twoFactor','appealSubmitted']){
  const {want,manifest}=legacyWhatsapp();assert.equal(whatsappResult(want,{...manifest,accountFlags:{[key]:true}}),null);
 }
});
test('only exact existing WhatsApp result codes are canonical confirmation results',()=>{
 const terminal=require('./cadastroConfirmedTerminal');
 for(const error of ['whatsapp_confirm','still_login_required:whatsapp_confirm'])assert.equal(terminal.isWhatsappError(error),true);
 for(const error of ['url_whatsapp','whatsapp_confirmed','whatsapp_confirm:unknown','login_form','recaptcha_error'])assert.equal(terminal.isWhatsappError(error),false);
});

test('the real worker result stores the canonical flag before settling the account result',async()=>{
 const fs=require('fs'),vm=require('vm'),source=fs.readFileSync(require.resolve('./worker'),'utf8');
 const start=source.indexOf('async function finishAccountProvisioningResult('),end=source.indexOf('async function prepareCadastroBrowser(',start);
 let manifest={accountFlags:{}};const desired={perfis:{account:{provisioningPending:true}}};
 const fn=vm.runInNewContext('('+source.slice(start,end).trim()+')',{
  require,Date,manifestStore:{update:async(_,fn)=>{manifest=fn(manifest)}},invalidateAccountFlagsCache(){},
  fileStore:{withDesiredFileLockUpdate:async fn=>fn(desired)},provisionAudit:{append(){}},
  recordLoginFlow:async(_,event)=>{manifest.loginFlow=require('./loginFlowState').evolve(manifest.loginFlow,event)},
  readJsonFile:()=>desired,desiredPath:'',clearIdentityFlags:async()=>{},setCaptchaCheckpointFlag:async()=>{throw Error('must_not_mark_captcha')}
 });
 await fn('account',{ok:false,error:'still_login_required:whatsapp_confirm'});
 assert.equal(manifest.accountFlags.whatsappConfirm,true);
 assert.equal(desired.perfis.account.provisioningPending,false);
 assert.equal(desired.perfis.account.provisioningResult.reason,'whatsapp_confirm');
 assert.equal(require('./loginFlowState').summarize({...manifest.accountFlags,loginFlow:manifest.loginFlow}),null);
});

test('the real nurse restores once and rechecks the current desired and manifest before migration',async()=>{
 const fs=require('fs'),vm=require('vm'),source=fs.readFileSync(require.resolve('./worker'),'utf8');
 const start=source.indexOf('    const terminalSnapshot=readJsonFile(desiredPath'),end=source.indexOf('    for(const [n]of controllers)',start),snippet=source.slice(start,end);
 assert.ok(start>0&&end>start);
 for(const changed of [false,true]){
  const original=legacyWhatsapp();let desired={perfis:{account:original.want}},manifest=original.manifest,writes=0;const events=[];
  const run=()=>vm.runInNewContext('(async()=>{'+snippet+'})()',{
   require,Date,readJsonFile:()=>desired,desiredPath:'',inShard:()=>true,
   manifestStore:{read:async()=>manifest,update:async(_,fn)=>{if(changed)desired={perfis:{account:{...original.want,provisioningPending:true}}};const next=fn(manifest);if(next!==manifest)writes++;manifest=next}},
   invalidateAccountFlagsCache(){},provisionAudit:{append:x=>events.push(x)}
  });
  await run();await run();
  assert.equal(writes,changed?0:1);assert.equal(events.length,changed?0:1);
  assert.equal(manifest.accountFlags.whatsappConfirm,changed?undefined:true);
 }
});
