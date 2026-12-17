'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),os=require('os'),path=require('path'),proof=require('./authChallengeEvidence');
test('evidence is captured before close with main and CAPTCHA DOM, safe attributes, actual submission and a bounded image',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'ct-auth-evidence-'));
 const browser=await require('puppeteer').launch({headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage();await page.setRequestInterception(true);page.on('request',r=>r.respond({status:200,contentType:'text/html; charset=utf-8',body:r.url().includes('fbsbx.com')?'<label><input type="checkbox" id="recaptcha-anchor">Não sou um robô</label>':'<body></body>'}));
  await page.goto('https://www.facebook.com/checkpoint/example?session=secret');
  await page.setContent('<script>const secret="never-export"</script><input type="hidden" value="secret-hidden"><input style="display:none" value="secret-value"><iframe width="340" height="400" src="https://www.fbsbx.com/captcha/recaptcha/iframe/?key=secret-key"></iframe>');
  for(const round of [100,200,300]){
   const p=await proof.capture({nome:'a-123',page,root,reason:'recaptcha_enterprise',manifest:{manualAuthRecovery:{at:round},loginFlow:{submittedAt:round+1}}});
   assert.equal(p.submittedThisRound,true);assert.equal(p.challenge.control,'checkbox');assert.ok(p.screenshotBase64.length>100);
   assert.ok(p.documents.some(d=>d.html.includes('Não sou um robô')));
   for(const s of ['secret-hidden','secret-value','secret-key','never-export','?session='])assert.equal(JSON.stringify(p).includes(s),false,s);
   assert.equal(proof.read('a-123',{root}).roundAt,round);
  }
  assert.deepEqual(fs.readdirSync(root).sort(),['a-123.json','a-123.previous.json']);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root,'a-123.previous.json'))).roundAt,200);
  const existing=await proof.capture({nome:'a-123',page,root,reason:'existing',manifest:{manualAuthRecovery:{at:1000},loginFlow:{submittedAt:301}}});assert.equal(existing.submittedThisRound,false);
  await page.evaluate(()=>{const h=document.createElement('div');h.id='ct-human-overlay-host';h.style.cssText='position:fixed;top:0;right:0;background:red';h.innerText='Local operator panel';document.documentElement.append(h)});
  const original=await page.evaluate(()=>document.getElementById('ct-human-overlay-host').getAttribute('style'));
  const observed=await proof.capture({nome:'a-123',page,root,reason:'operator_observed_state',manifest:{loginFlow:{verifiedAt:1234}}});
  assert.ok(observed.screenshotBase64);assert.equal(observed.operatorPanelHidden,true);assert.equal(observed.verifiedAt,1234);
  assert.equal(await page.evaluate(()=>document.getElementById('ct-human-overlay-host').getAttribute('style')),original);
  await assert.rejects(proof.capture({nome:'a-123',page,root,reason:'failed',assertHealthy:()=>{throw Error('proxy_lost')}}),/proxy_lost/);
 }finally{await browser.close();fs.rmSync(root,{recursive:true,force:true})}
});
test('evidence export rejects traversal and omits screenshots containing a password form',async()=>{
 for(const n of ['../a','..','a/b','a\\b',''])assert.throws(()=>proof.fileFor(n),/invalid_evidence/);
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'ct-auth-password-'));
 const browser=await require('puppeteer').launch({headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage();await page.setRequestInterception(true);page.on('request',r=>r.respond({status:200,contentType:'text/html',body:'<body></body>'}));
  await page.goto('https://www.facebook.com/login/');await page.setContent('<input name="email" value="private-login"><input type="password" value="private-pass">');
  const p=await proof.capture({nome:'test-1',page,root,manifest:{}});assert.equal(p.screenshotBase64,null);assert.equal(p.imageError,'password_form_visible');
  assert.equal(p.documents[0].html.includes('private-pass'),false);assert.equal(p.documents[0].html.includes('private-login'),false);
 }finally{await browser.close();fs.rmSync(root,{recursive:true,force:true})}
});
