'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {advance}=require('./postLoginWelcome');

test('a visible next-stage control inside nested frames leaves the welcome-only wait without clicking it',{timeout:20000},async()=>{
 const browser=await require('puppeteer').launch({headless:true,executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',args:['--no-sandbox']});
 try{
  const page=await browser.newPage();await page.setRequestInterception(true);
  page.on('request',request=>{
   const host=new URL(request.url()).hostname;
   const body=host==='www.facebook.com'?'<iframe width="500" height="320" src="https://www.fbsbx.com/fixture"></iframe>':
    host==='www.fbsbx.com'?'<iframe width="400" height="220" src="https://www.google.com/recaptcha/enterprise/anchor"></iframe>':
    host==='www.google.com'?'<label><input type="checkbox" id="recaptcha-anchor" onclick="window.unexpectedClick=true">Não sou um robô</label>':'';
   request.respond({status:200,contentType:'text/html; charset=utf-8',body}).catch(()=>{});
  });
  await page.goto('https://www.facebook.com/two_step_verification/authentication/',{waitUntil:'networkidle0'});
  const controlFrame=page.frames().find(frame=>frame.url().includes('www.google.com'));
  assert.ok(controlFrame);
  const evidence=await require('./loginChallengeEvidence').read(page);assert.equal(evidence?.control,'checkbox');
  const result=await advance(page,{timeoutMs:1500,authenticated:async()=>false});
  assert.equal(result.ok,true,JSON.stringify(result));assert.equal(result.skipped,true);assert.equal(result.nextStep,'visible_challenge');
  assert.equal(await controlFrame.evaluate(()=>window.unexpectedClick===true),false);
 }finally{await browser.close()}
});
