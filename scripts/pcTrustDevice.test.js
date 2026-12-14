'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(require.resolve('./pcSessionLogin'),'utf8');
const chunk=source.slice(source.indexOf('async function isTrustScreen('),source.indexOf('async function waitForLoginImageCaptcha('));
function driver(){return vm.runInNewContext(chunk+';({clickTrustButton,clickTrustThisDevice})',{require,String,Date,logger:{info(){},warn(){}},pageUrl:p=>p.url(),stripCheckpointSrc:s=>s,sleep:ms=>new Promise(r=>setTimeout(r,ms))});}
async function fixture(html,action){
 const browser=await require('puppeteer').launch({headless:true,executablePath:require('./fileStore').findChromeStablePath(),args:['--no-sandbox']});
 try{const page=await browser.newPage();await page.setRequestInterception(true);page.on('request',r=>r.respond({status:200,contentType:'text/html',body:html}));await page.goto('https://www.facebook.com/two_factor/remember_browser/');await action(page);}finally{await browser.close();}
}
test('post-2FA always-confirm choice uses a real pointer click and never selects trust',{timeout:30000},async()=>{
 await fixture('<button style="display:none">Sempre confirmar que sou eu</button><button disabled>Sempre confirmar que sou eu</button><button style="width:300px;height:60px" onpointerdown="window.hits=(window.hits||0)+1">Sempre confirmar que sou eu</button><button onclick="window.wrong=true">Confiar neste dispositivo</button>',async page=>{
  assert.equal(await driver().clickTrustButton(page),true);assert.equal(await page.evaluate(()=>window.hits),1);assert.equal(await page.evaluate(()=>window.wrong),undefined);
 });
});
test('remember-browser waits for a late rendered control and confirms the next page',{timeout:30000},async()=>{
 await fixture('<p>Carregando</p><script>setTimeout(()=>{document.body.innerHTML=`<button style="width:300px;height:60px" onclick="window.hits=(window.hits||0)+1;history.pushState({},\'\',\'/\');document.body.innerHTML=\'<main role=feed>Pronto</main>\'">Sempre confirmar que sou eu</button>`},2500)</script>',async page=>{
  const r=await driver().clickTrustThisDevice(page,'fixture',{timeoutMs:8000});assert.equal(r.left,true,JSON.stringify(r));assert.equal(r.clicked,true);assert.equal(await page.evaluate(()=>window.hits),1);
 });
});
