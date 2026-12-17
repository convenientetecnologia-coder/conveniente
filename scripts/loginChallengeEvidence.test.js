'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{inspect}=require('./loginChallengeEvidence');
test('a visible nested challenge inside the Facebook referer frame is recognized but a hidden owner is rejected',async()=>{
 const browser=await require('puppeteer').launch({headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage();await page.setRequestInterception(true);
  page.on('request',r=>r.respond({status:200,contentType:'text/html; charset=utf-8',body:r.url().includes('referer_frame.php')?'<iframe width="302" height="76" src="https://www.google.com/recaptcha/enterprise/anchor?k=secret"></iframe>':r.url().includes('google.com/recaptcha')?'<label><input type="checkbox" id="recaptcha-anchor">Não sou um robô</label>':'<body></body>'}));
  for(const hidden of [false,true]){
   await page.goto('https://web.facebook.com/two_step_verification/authentication/');
   await page.setContent(`<iframe style="${hidden?'display:none;':''}width:320px;height:500px" src="https://web.facebook.com/common/referer_frame.php"></iframe>`);
   await new Promise(r=>setTimeout(r,100));
   assert.equal(await page.evaluate(inspect),null);
   const result=await require('./loginChallengeEvidence').read(page);assert.equal(!!result,!hidden);
   if(result){assert.equal(result.nested,true);assert.equal(JSON.stringify(result).includes('secret'),false);}
  }
 }finally{await browser.close()}
});
test('only a visible known CAPTCHA frame on the real authentication surface is accepted',async()=>{
 const browser=await require('puppeteer').launch({headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage();await page.setRequestInterception(true);page.on('request',r=>r.respond({status:200,contentType:'text/html; charset=utf-8',body:/google.com|fbsbx.com|recaptcha.net/.test(r.url())?'<label><input type="checkbox" id="recaptcha-anchor">Não sou um robô</label>':'<body></body>'}));
  const fb='https://www.fbsbx.com/captcha/recaptcha/iframe/?secret=must-not-appear';
  const google='https://www.google.com/recaptcha/enterprise/anchor?k=must-not-appear';
  for(const row of [
   ['https://web.facebook.com/two_step_verification/authentication/',fb,'width:340px;height:500px',true],
   ['https://web.facebook.com/login.php',google,'width:302px;height:76px',true],
   ['https://web.facebook.com/two_step_verification/authentication/',fb,'display:none',false],
   ['https://web.facebook.com/two_step_verification/authentication/',fb,'width:1px;height:1px',false],
   ['https://web.facebook.com/two_step_verification/authentication/',google+'&size=invisible','width:302px;height:76px',false],
   ['https://web.facebook.com/two_step_verification/authentication/','https://example.test/recaptcha/enterprise/anchor','width:302px;height:76px',false],
   ['https://web.facebook.com/messages/',fb,'width:340px;height:500px',false],
   ['https://example.test/login/',fb,'width:340px;height:500px',false]
  ]){
   await page.goto(row[0]);await page.setContent(`${row[0].includes('/messages/')?'<main role="grid">Messenger</main>':''}<iframe style="${row[2]}" src="${row[1]}"></iframe>`);
   const result=await require('./loginChallengeEvidence').read(page);assert.equal(!!result,row[3],row.join(' '));
   if(result){assert.equal(result.kind,'recaptcha');assert.equal(JSON.stringify(result).includes('must-not-appear'),false);}
  }
  await page.goto('https://web.facebook.com/two_step_verification/authentication/');await page.setContent(`<section aria-hidden="true"><iframe src="${fb}" width="340" height="500"></iframe></section>`);
  assert.equal(await page.evaluate(inspect),null);
  await page.setContent(`<iframe src="${fb}" width="340" height="500"></iframe><section style="position:fixed;inset:0;z-index:9;background:white">Proteja sua conta<button>Continuar</button></section>`);
  assert.equal(await require('./loginChallengeEvidence').read(page),null,'a challenge covered by the real security screen is not visible');
  await page.setContent('<p>Carregando...</p>');assert.equal(await page.evaluate(inspect),null);
 }finally{await browser.close()}
});
test('the real submit observer returns a visible CAPTCHA without replaying credentials or consuming its whole wait',async()=>{
 const browser=await require('puppeteer').launch({headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage();await page.setRequestInterception(true);page.on('request',r=>r.respond({status:200,contentType:'text/html; charset=utf-8',body:r.url().includes('fbsbx.com')?'<label><input type="checkbox" id="recaptcha-anchor">Não sou um robô</label>':'<body></body>'}));
  await page.goto('https://web.facebook.com/login/');
  await page.setContent('<form><input name="pass" type="password"><button type="submit">Entrar</button></form>');
  await page.evaluate(()=>{window.clicks=0;document.querySelector('form').onsubmit=e=>{e.preventDefault();window.clicks++;document.body.innerHTML='<iframe width="340" height="500" src="https://www.fbsbx.com/captcha/recaptcha/iframe/"></iframe>'}});
  const result=await require('./credentialForm').submit(page,{password:'fixture',settleMs:1500});
  assert.equal(result.ok,false);assert.equal(result.terminal,'captcha_checkpoint');assert.equal(result.error,'recaptcha_enterprise');
  assert.equal(result.submitted,true);assert.equal(await page.evaluate(()=>window.clicks),1);assert.equal(result.challengeEvidence?.reason,'visible_recaptcha_challenge');
 }finally{await browser.close()}
});
