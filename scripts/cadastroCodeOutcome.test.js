'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(require.resolve('./worker'),'utf8');
test('email, phone and WhatsApp challenges cannot acquire another unfinished-login marker',async()=>{
 for(const key of ['accountCodeEmail','accountCodePhone','accountCodeWhatsapp','whatsappConfirm']){
  let man={accountFlags:{[key]:true}};
  const start=source.indexOf('async function recordLoginFlow('),end=source.indexOf('async function setLoginRequiredFlag(',start);
  const record=vm.runInNewContext(source.slice(start,end)+';recordLoginFlow',{manifestStore:{update:async(_,fn)=>{man=fn(man)}},require});
  await record('fixture',{error:'account_security:account_code_phone_whatsapp'});
  assert.equal(man.loginFlow,undefined);
 }
 for(const name of ['setLoginRequiredFlag','setLoginRemediateFailedFlag']){
  const start=source.indexOf('async function '+name+'('),end=source.indexOf('\n}',start)+2;
  const handler=vm.runInNewContext('('+source.slice(start,end)+')',{require:()=>{throw Error('a security result cannot enter generic login handling')}});
    for(const reason of ['account_security:account_code_phone_whatsapp','account_security:account_code_email','account_security:device_unlock_required'])await handler('fixture',{reason});
 }
});
