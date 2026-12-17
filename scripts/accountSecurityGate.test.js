'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),gate=require('./accountSecurityGate');
const vm=require('node:vm');
function screen({heading='Robson, verifique suas informações de login para desbloquear sua Conta Meta',social=false,labelOnly=false,disabled=false,buttonPresent=true,buttonText='Começar',pathname='/checkpoint/828281030927956/',bodyText=null,codeInputs=false}={}){
 const node=text=>({innerText:text,getBoundingClientRect:()=>({width:400,height:100}),closest:()=>null,getAttribute:()=>null});
 const title=node(heading),button={...node(labelOnly?'':buttonText),disabled,getAttribute:k=>k==='aria-label'&&labelOnly?buttonText:null};
 const document={body:{innerText:bodyText||heading+' Sua conta foi bloqueada porque pode ter sido hackeada. Começar'},querySelectorAll:selector=>selector.includes('h1,h2')?[title]:selector==='input,[role="radio"]'?(codeInputs?[node('radio')]:[]):selector==='button,[role="button"],label,[role="radio"]'?(codeInputs?[node('WhatsApp Receber o código'),node('SMS Receber o código')]:[]):selector==='[role="grid"],[role="feed"]'?(social?[node('feed')]:[]):selector==='[role="dialog"],[aria-modal="true"]'?[]:selector==='button,[role="button"],a[role="link"]'?(buttonPresent?[button]:[]):[]};
 const inspect=vm.runInNewContext('('+gate.inspect.toString()+')',{document,location:{hostname:'www.facebook.com',pathname},getComputedStyle:()=>({display:'block',visibility:'visible'})});
 return inspect();
}
test('observed Meta login-information checkpoint recognizes its Start entry without declaring bad cookies',()=>{
 assert.equal(screen().state,'entry');assert.equal(screen({labelOnly:true}).state,'entry');assert.equal(screen({disabled:true}).state,'security');
});

const protectionHeading='Haroldo, proteja sua conta para continuar usando o Facebook';
const protectionBody=protectionHeading+' Detectamos atividade suspeita na sua conta do Facebook. Conclua estas etapas para protegê-la. Passe em uma verificação de segurança. Confirme que esta conta é sua. Talvez possamos fazer isso automaticamente. Continuar';
test('observed protect-account checkpoint recognizes Continue and does not misclassify cookies',()=>{
 const options={heading:protectionHeading,bodyText:protectionBody,buttonText:'Continuar'};
 assert.equal(screen(options).state,'entry');assert.equal(screen({...options,disabled:true}).state,'security');
 assert.equal(screen({...options,pathname:'/messages/',heading:'Conversa',social:true}).state,'none');
 assert.equal(screen({...options,pathname:'/messages/',heading:'Conversa'}).state,'none');
});

test('observed Choose identity method checkpoint identifies SMS and WhatsApp radio choices without an earlier screen heading',()=>{
 const options={heading:'Escolha uma forma de confirmar sua identidade',bodyText:'Escolha uma forma de confirmar sua identidade Arnaldo Guedes Facebook WhatsApp Receber o código em +5511000000000 SMS Receber o código em +5511000000000 Continuar',buttonText:'Continuar',codeInputs:true};
 const result=screen(options);assert.equal(result.state,'code');assert.equal(result.phone,true);assert.equal(result.whatsapp,true);assert.equal(result.reason,'account_code_phone_whatsapp');
 assert.equal(screen({...options,heading:'Conversa',pathname:'/messages/',social:true}).state,'none');
 assert.equal(screen({...options,codeInputs:false}).state,'none');
});

test('the actual Continue click and next-screen DOM inspection identify the observed code choices on the same flow',async()=>{
 let clicked=false,saved,now=0;const node=text=>({innerText:text,getBoundingClientRect:()=>({width:400,height:100}),closest:()=>null,getAttribute:()=>null});
 const button={...node('Continuar'),disabled:false,click:()=>{clicked=true}};
 const choiceText='Escolha uma forma de confirmar sua identidade Arnaldo Guedes Facebook WhatsApp Receber o código em +5511000000000 SMS Receber o código em +5511000000000 Continuar';
 const document={body:{get innerText(){return clicked?choiceText:protectionBody}},querySelectorAll:selector=>selector.includes('h1,h2')?[node(clicked?'Escolha uma forma de confirmar sua identidade':protectionHeading)]:selector==='input,[role="radio"]'?(clicked?[node('radio')]:[]):selector==='button,[role="button"],label,[role="radio"]'?(clicked?[node('WhatsApp Receber o código'),node('SMS Receber o código')]:[]):selector==='button,[role="button"],a[role="link"]'?[button]:[]};
 const sandbox={document,location:{hostname:'www.facebook.com',pathname:'/checkpoint/828281030927956/'},getComputedStyle:()=>({display:'block',visibility:'visible'})};
 const code={state:'code',phone:true,whatsapp:true,reason:'account_code_phone_whatsapp'};
 const page={evaluate:async fn=>JSON.parse(JSON.stringify(vm.runInNewContext('('+fn.toString()+')()',sandbox)))};
 const result=await gate.check({page,nome:'fixture',clock:()=>now,sleep:async ms=>now+=ms,persist:async(n,state)=>{saved=state}});
 assert.equal(clicked,true);assert.equal(result.ok,false);assert.deepEqual(saved,code);
});
test('the same wording inside a social feed is not an account restriction',()=>{
 assert.equal(screen({heading:'Conversa',social:true}).state,'none');
});
test('operator device policy persists the unified recovery flag and exact reason without claiming a code channel',async()=>{
 let man={loginFlow:{stage:'technical_wait'},accountFlags:{loginRequired:true,loginRemediateFailed:true,loginRemediateFailedReason:'timeout'}};
 const mod={exports:{}},source=require('node:fs').readFileSync(require.resolve('./accountSecurityGate'),'utf8');
 vm.runInNewContext(source,{module:mod,require:id=>{if(id==='./interactionLease')return {assert(){}};assert.equal(id,'./manifestStore');return {update:async(nome,fn)=>{man=fn(man)}}}});
 const result=await mod.exports.check({nome:'fixture',page:{evaluate:async()=>({state:'device',reason:'device_unlock_required'})}});
 assert.equal(result.ok,false);assert.equal(man.accountFlags.whatsappConfirm,true);assert.equal(man.accountFlags.accountCodePhone,undefined);assert.equal(man.accountFlags.accountCodeWhatsapp,undefined);assert.equal(man.accountFlags.accountCodeEmail,undefined);assert.equal(man.accountSecurity.reason,'device_unlock_required');assert.equal(man.loginFlow,undefined);assert.equal(man.accountFlags.loginRemediateFailed,undefined);assert.equal(man.accountFlags.loginRequired,undefined);
});
test('observed device mismatch is a distinct account restriction only when no security start is offered',()=>{
 const heading='Alfredo, entre com outro dispositivo para desbloquear sua conta da Meta',bodyText=heading+' O dispositivo que está usando não corresponde à conta que você quer desbloquear. Por isso, não é seguro continuar.';
 assert.equal(screen({heading,bodyText,buttonPresent:false}).state,'device');assert.equal(screen({heading,bodyText}).state,'entry');
 assert.equal(screen({heading,buttonPresent:false}).state,'security');assert.equal(screen({heading:'Conversa',bodyText,social:true,buttonPresent:false}).state,'none');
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
 assert.equal((await gate.check(options)).ok,false);assert.equal(clicks,1);assert.equal(now,120000);
});

test('security heading can precede its button, then the next code screen may load slowly on the same attempt',async()=>{
 let now=0,clickedAt=null,saved,clicks=0;
 const code={state:'code',phone:true,whatsapp:true,reason:'account_code_phone_whatsapp'};
 const page={evaluate:async fn=>{
  if(fn!==gate.inspect){clicks++;clickedAt=now;return true;}
  if(clickedAt!==null)return now-clickedAt<60000?{state:'security'}:code;
  return now<90000?{state:'security'}:{state:'entry'};
 }};
 const out=await gate.check({page,nome:'slow',clock:()=>now,sleep:async ms=>now+=ms,persist:async(n,value)=>saved=value});
 assert.equal(now,150000);assert.equal(clicks,1);assert.equal(out.ok,false);assert.deepEqual(saved,code);assert.equal(out.reason,'account_code_phone_whatsapp');
});

test('a security page whose controls never mount stays unconfirmed, never becomes an invented restriction',async()=>{
 let now=0;const page={evaluate:async()=>({state:'security'})};
 const out=await gate.check({page,clock:()=>now,sleep:async ms=>now+=ms,persist:async()=>{throw Error('not a confirmed restriction')}});
 assert.equal(now,120000);assert.equal(out.reason,'security_step_unconfirmed');assert.equal(out.ok,false);
});
test('ordinary page does not persist a restriction or click',async()=>{
 const result=await gate.check({nome:'test',page:{evaluate:async fn=>{assert.equal(fn,gate.inspect);return {state:'none'}}},persist:async()=>{throw Error('unexpected restriction')}});
 assert.equal(result.ok,true);assert.equal(gate.fromFlags({accountCodeWhatsapp:true}),'account_code');
});

test('navigation can destroy the click ACK and inspection context; wait calmly on the same chair and never click twice',async()=>{
 let now=0,clicks=0,saved;const code={state:'code',phone:true,reason:'account_code_phone'};
 const page={evaluate:async fn=>{if(fn!==gate.inspect){clicks++;throw Error('Execution context was destroyed, most likely because of a navigation.')}if(!clicks)return {state:'entry'};if(now<20000)throw Error('Cannot find context with specified id');return code}};
 const result=await gate.check({page,clock:()=>now,sleep:async ms=>now+=ms,persist:async(n,state)=>saved=state});
 assert.equal(clicks,1);assert.equal(now,20000);assert.equal(result.ok,false);assert.deepEqual(saved,code);
});

test('a navigation that never settles stays unconfirmed instead of becoming healthy or a fabricated restriction',async()=>{
 let now=0;const page={evaluate:async()=>{throw Error('Execution context was destroyed')}};
 const result=await gate.check({page,timeoutMs:5000,clock:()=>now,sleep:async ms=>now+=ms,persist:async()=>assert.fail('no observed restriction')});
 assert.equal(now,5000);assert.equal(result.ok,false);assert.equal(result.reason,'security_step_unconfirmed');
});

test('losing the chair stops security polling before another page evaluation',async()=>{
 let now=0,evaluations=0;const page={evaluate:async()=>{evaluations++;throw Error('Execution context was destroyed')}};
 await assert.rejects(gate.check({page,clock:()=>now,sleep:async ms=>now+=ms,assertHealthy:()=>{if(now)throw Error('interaction_without_healthy_proxy_turn')}}),/interaction_without_healthy_proxy_turn/);
 assert.equal(evaluations,1);
});
