'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),gate=require('./accountSecurityGate');
const vm=require('node:vm');
function screen({heading='Robson, verifique suas informações de login para desbloquear sua Conta Meta',social=false,labelOnly=false,disabled=false}={}){
 const node=text=>({innerText:text,getBoundingClientRect:()=>({width:400,height:100}),closest:()=>null,getAttribute:()=>null});
 const title=node(heading),button={...node(labelOnly?'':'Começar'),disabled,getAttribute:k=>k==='aria-label'&&labelOnly?'Começar':null};
 const document={body:{innerText:heading+' Sua conta foi bloqueada porque pode ter sido hackeada. Começar'},querySelectorAll:selector=>selector.includes('h1,h2')?[title]:selector==='[role="grid"],[role="feed"]'?(social?[node('feed')]:[]):selector==='[role="dialog"],[aria-modal="true"]'?[]:selector==='button,[role="button"],a[role="link"]'?[button]:[]};
 const inspect=vm.runInNewContext('('+gate.inspect.toString()+')',{document,location:{hostname:'www.facebook.com',pathname:'/checkpoint/828281030927956/'},getComputedStyle:()=>({display:'block',visibility:'visible'})});
 return inspect();
}
test('observed Meta login-information checkpoint recognizes its Start entry without declaring bad cookies',()=>{
 assert.equal(screen().state,'entry');assert.equal(screen({labelOnly:true}).state,'entry');assert.equal(screen({disabled:true}).state,'security');
});
test('the same wording inside a social feed is not an account restriction',()=>{
 assert.equal(screen({heading:'Conversa',social:true}).state,'none');
});
for(const state of [{state:'code',phone:true,whatsapp:false,reason:'account_code_phone'},{state:'code',phone:false,whatsapp:true,reason:'account_code_whatsapp'},{state:'code',phone:true,whatsapp:true,reason:'account_code_phone_whatsapp'},{state:'selfie',reason:'identity_confirm_selfie'}]){
 test('explicit security result is persisted and blocks automation: '+state.reason,async()=>{
  let saved;const result=await gate.check({nome:'test',page:{evaluate:async()=>state},persist:async(name,value)=>{assert.equal(name,'test');saved=value}});
  assert.equal(result.ok,false);assert.deepEqual(saved,state);
 });
}
test('security entry gets one bounded attempt; an unresolved screen never becomes healthy',async()=>{
 let now=0,clicks=0;const page={evaluate:async fn=>fn===gate.inspect?{state:'entry'}:(clicks++,true)};
 const options={nome:'test',page,clock:()=>now,sleep:async ms=>now+=ms,persist:async()=>{throw Error('not an identified restriction')}};
 assert.equal((await gate.check(options)).ok,false);assert.equal(clicks,1);assert.equal(now,45000);
});
test('ordinary page does not persist a restriction or click',async()=>{
 const result=await gate.check({nome:'test',page:{evaluate:async fn=>{assert.equal(fn,gate.inspect);return {state:'none'}}},persist:async()=>{throw Error('unexpected restriction')}});
 assert.equal(result.ok,true);assert.equal(gate.fromFlags({accountCodeWhatsapp:true}),'account_code');
});
