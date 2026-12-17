'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm');
const review = require('../public/login-device-review');
const flow = require('./loginFlowState'), state = require('./accountProvisioningState');
const source = fs.readFileSync(require.resolve('./pcSessionLogin'),'utf8');
const detector = source.slice(source.indexOf('function otherDeviceApprovalText('),source.indexOf('async function passAuthenticatorCode('));

async function observe(text, url='https://www.facebook.com/auth_platform/example', hasCodeField=false) {
  let time = 1000;
  const check = vm.runInNewContext(detector+'\nleaveOtherDeviceApproval',{
    URL, Date:{now:()=>time}, markAuthField:async()=>hasCodeField, pageText:async()=>text,
    pageUrl:()=>url, sleep:async ms=>{time+=ms}
  });
  return check({});
}
test('an explicit device approval pauses for the owner; unrelated screens cannot claim it',async()=>{
  for(const text of ['verifique seu outro dispositivo','enviamos uma notificacao para seu outro aparelho','check your other device']){
    const result=await observe(text);
    assert.equal(result.terminal,'other_device_approval_required');
    assert.equal(result.ok,false);
    const desired={perfis:{a:{provisioningPending:true}}};
    await state.settle([{...result,profileName:'a'}],{update:async fn=>fn(desired)});
    assert.equal(desired.perfis.a.provisioningPending,false);
    assert.equal(desired.perfis.a.provisioningResult.reason,'device_confirmation');
    const loginStatus=flow.summarize({loginFlow:flow.evolve(null,result)});
    assert.equal(loginStatus.label,review.label);
    assert.equal(review.applies({...desired.perfis.a,loginStatus}),true);
  }
  for(const args of [['aguardando aprovacao'],['escolha um metodo: notificacao em outro dispositivo'],['digite o codigo enviado por whatsapp'],['verifique seu outro dispositivo','https://www.facebook.com/messages/'],['check your other device','https://example.test/login'],['verifique seu outro dispositivo',undefined,true]]){
    assert.equal((await observe(...args)).terminal,undefined);
  }
});
test('an archived login result only matches the original submission and completed attempt',()=>{
  const error='still_login_required:auth_platform';
  const p={stockAccountId:5258,loginStatus:{key:'incomplete'},loginFlow:{stage:'incomplete',error,submittedAt:1797462062114,at:1797462087810},
    provisioningResult:{state:'blocked',reason:'login_required',error,at:1797462087815}};
  assert.equal(review.applies(p),true);
  assert.equal(require('./accountWorkStatus').assess({stockAccountId:p.stockAccountId,want:p,loginFlow:p.loginFlow}).loginStatus?.label,review.label);
  const recovery=require('./cadastroRecovery');
  assert.equal(recovery.eligible(p,{stockAccountId:p.stockAccountId,loginFlow:p.loginFlow,login:'fixture',password:'fixture',accountFlags:{loginRequired:true,loginRemediateFailedReason:'login_attempt_budget'}}),false);
  for(const change of [{stockAccountId:1},{loginFlow:{...p.loginFlow,submittedAt:p.loginFlow.submittedAt+1}},
    {provisioningResult:{...p.provisioningResult,at:p.provisioningResult.at+1}},
    {loginFlow:{...p.loginFlow,stage:'verified'}},{provisioningPending:true},{whatsappConfirm:true},
    {twoFactor:true},{trabalhando:true},{loginStatus:{key:'awaiting_new_password'}}]) assert.equal(review.applies({...p,...change}),false);
});
