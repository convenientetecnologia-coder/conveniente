'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const evidence=require('./loginChallengeEvidence'),gate=require('./accountSecurityGate'),classify=require('./captchaClassification');
test('URL, generic checkpoint and security step codes are never CAPTCHA verdicts',()=>{
 for(const r of ['url_checkpoint','configure_blocked_url_checkpoint','checkpoint_interstitial','account_security_entry','account_security_unresolved','security_verification_pending','account_code_phone','account_code_phone_whatsapp','https://facebook.com/checkpoint/captcha']){
  assert.equal(classify.isCaptcha(r),false,r);assert.notEqual(require('./accountProvisioningState').restriction(r),'captcha_checkpoint',r);
 }
 for(const r of ['checkpoint_captcha','recaptcha_enterprise','captcha_after_cookie_continue_password'])assert.equal(classify.isCaptcha(r),true);
});
test('the native CAPTCHA writer rejects route-only hints and cannot overwrite a confirmed code requirement',async()=>{
 const fs=require('fs'),vm=require('vm'),source=fs.readFileSync(require.resolve('./worker'),'utf8');
 const start=source.indexOf('async function setCaptchaCheckpointFlag('),end=source.indexOf('\n}',start)+2;
 const write=vm.runInNewContext('('+source.slice(start,end)+')',{
  require,refuseOutsideCadastroMark:()=>false,browserHelper:{isMarketplaceDocCheckpointUrl:()=>false},ownProfileProofIsFresh:async()=>false,
  controllers:new Map(),readAccountFlags:async()=>({accountCodePhone:true,accountCodeWhatsapp:true})
 });
 assert.equal((await write('fixture',{reason:'url_checkpoint'})).marked,false);
 assert.equal((await write('fixture',{reason:'captcha_checkpoint'})).error,'specific_security_requirement');
});
test('explicit human inspection can read a direct browser without navigation or exposing credentials',async()=>{
 let reads=0;const page={url:()=> 'https://www.facebook.com/checkpoint/1/',frames:()=>[],evaluate:async fn=>{reads++;return fn===gate.inspect?{state:'code',phone:true,reason:'account_code_phone'}:fn===evidence.inspect?null:false}};
 const browser={isConnected:()=>true,__ctNetworkPurpose:'virtus',pages:async()=>[page]};
 const r=await require('./browserInspection').inspect({browser,summaryOnly:true,allowDirectHuman:true,assertHealthy:()=>{}});
 assert.equal(r.ok,true);assert.equal(r.observed.security.state,'code');assert.ok(reads>0);
 assert.equal(r.observed.text,undefined);assert.equal(r.screenshotBase64,undefined);
 assert.equal((await require('./browserInspection').inspect({browser,summaryOnly:true,allowDirectHuman:false})).error,'inspection_requires_proxy_session');
});
test('real Chrome: Continue and WhatsApp/SMS/email pages outrank generic checkpoint text; empty frames are not evidence',async()=>{
 const browser=await require('puppeteer').launch({headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage();await page.setRequestInterception(true);page.on('request',r=>r.respond({status:200,contentType:'text/html',body:'<body></body>'}));
  await page.goto('https://www.facebook.com/checkpoint/828281030927956/');
  const protect='<h1>Proteja sua conta para continuar usando o Facebook</h1><p>Detectamos atividade suspeita. Passe em uma verificação de segurança.</p><button>Continuar</button>';
  const choices=channels=>'<h1>Escolha uma forma de confirmar sua identidade</h1>'+channels.map(x=>`<label><input type="radio" name="code">${x} Receber o código</label>`).join('')+'<button>Continuar</button>';
  await page.setContent(protect);assert.equal((await page.evaluate(gate.inspect)).state,'entry');
  assert.equal((await require('./browser').detectLoginRequired(page)).reason,'account_security_entry');
  let now=0,saved;await page.evaluate(html=>document.querySelector('button').onclick=()=>{document.body.innerHTML=html},choices(['WhatsApp','SMS']));
  const continued=await gate.check({page,clock:()=>now,sleep:async ms=>now+=ms,persist:async(n,s)=>saved=s});
  assert.equal(continued.state,'code');assert.equal(saved.phone,true);assert.equal(saved.whatsapp,true);
  assert.equal((await require('./browser').detectLoginRequired(page)).reason,'account_code_phone_whatsapp');
  await page.setContent(choices(['SMS']));assert.equal((await require('./browser').detectLoginRequired(page)).reason,'account_code_phone');
  await page.setContent(choices(['Email']));assert.equal((await require('./browser').detectLoginRequired(page)).reason,'account_code_email');
  await page.evaluate(()=>history.pushState({},'', '/'));
  await page.setContent(choices(['SMS']));assert.equal((await require('./browser').detectLoginRequired(page)).reason,'account_code_phone','the same DOM is recognized without a checkpoint URL');
  await page.setContent('<h1>Verifique seu email</h1><p>Insira o código</p><input><button>Continuar</button>');
  assert.equal((await require('./browser').detectLoginRequired(page)).reason,'account_code_email');
  await page.goto('https://www.facebook.com/two_step_verification/authentication/');
  await page.setContent('<iframe width="340" height="500" src="https://www.fbsbx.com/captcha/recaptcha/iframe/"></iframe>');
  assert.equal(await evidence.read(page),null,'an empty painted iframe is not a challenge');
  assert.equal(classify.isCaptcha((await require('./browser').detectLoginRequired(page)).reason),false);
  await page.setContent('<label><input type="checkbox">Não sou um robô</label>');
  assert.equal((await evidence.read(page)).control,'checkbox');
  assert.equal((await require('./browser').detectLoginRequired(page)).reason,'recaptcha_enterprise');
 }finally{await browser.close()}
});
test('real Chrome: a simple Continue can complete its security step without creating any CAPTCHA flag',async()=>{
 const browser=await require('puppeteer').launch({headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage();await page.setRequestInterception(true);page.on('request',r=>r.respond({status:200,contentType:'text/html',body:'<body></body>'}));
  await page.goto('https://www.facebook.com/checkpoint/828281030927956/');
  await page.setContent('<h1>Proteja sua conta para continuar usando o Facebook</h1><p>Detectamos atividade suspeita. Verificação de segurança</p><button>Continuar</button>');
  await page.evaluate(()=>document.querySelector('button').onclick=()=>{history.pushState({},'', '/messages/');document.body.innerHTML='<main role="grid">Messenger</main>'});
  let now=0;const result=await gate.check({page,clock:()=>now,sleep:async ms=>now+=ms,persist:async()=>assert.fail('no restriction was observed')});
  assert.equal(result.ok,true);assert.equal(await evidence.read(page),null);
 }finally{await browser.close()}
});
