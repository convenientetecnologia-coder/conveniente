'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),http=require('node:http'),vm=require('node:vm');
test('controlled Chrome keeps one process/page, captures an event during the form, sends a reply at the boundary and resumes the remaining form',async t=>{
 const server=http.createServer((req,res)=>{res.setHeader('Content-Type','text/html');res.end(req.url==='/messages'?'<textarea id="reply"></textarea><button id="send" onclick="document.getElementById(\'sent\').textContent=document.getElementById(\'reply\').value">Send</button><div id="sent"></div>':'<input id="title"><button id="publish" onclick="document.body.dataset.confirmed=\'true\'">Publish</button>');});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 const browser=await require('puppeteer').launch({headless:true,args:['--no-proxy-server','--disable-background-networking','--disable-extensions']});t.after(()=>browser.close());
 const config={virtus:{sessionRhythm:{enabled:true}}};
 const session=require('./accountDirectSession').install(browser,'fixture',{config});const page=await session.primaryPage(),pid=browser.process().pid;
 const root='http://127.0.0.1:'+server.address().port;
 const release=await session.ui.acquireWork();
 await page.goto(root+'/marketplace/create/item');await page.type('#title','Item one');
 let captured=false;page.on('console',msg=>{if(msg.text()==='fixture-inbound')captured=true;});await page.evaluate(()=>console.log('fixture-inbound'));
 assert(captured,'passive event listener stays installed while work owns the page');
 const reply=session.ui.run(async()=>{
   await page.goto(root+'/messages');await page.type('#reply','Fixture response');await page.click('#send');
   assert.equal(await page.$eval('#sent',el=>el.textContent),'Fixture response');return {ok:true};
 },{reply:true});
 assert.equal(await page.$eval('#title',el=>el.value),'Item one','draft is not navigated away before publication');
 await page.click('#publish');assert.equal(await page.evaluate(()=>document.body.dataset.confirmed),'true');
 await session.ui.checkpoint();assert.equal((await reply).ok,true);
 await page.goto(root+'/marketplace/create/item');await page.type('#title','Item two');await page.click('#publish');
 assert.equal(await page.evaluate(()=>document.body.dataset.confirmed),'true');await release();
 assert.equal(browser.process().pid,pid);assert.equal((await browser.pages()).length,1);assert.equal(await session.primaryPage(),page);
 assert.equal(browser.process().spawnargs.some(a=>a.startsWith('--proxy-server=')),false);
});
test('actual server panel session fields round-trip through real DOM and API normalization',async t=>{
 const html=fs.readFileSync(path.join(__dirname,'../public/index.html'),'utf8');
 const a=html.indexOf('      const sessionEnabledEl = '),b=html.indexOf('      const countryIdEl = ',a);assert(a>0&&b>a);
 const source=html.slice(a,b);
 const browser=await require('puppeteer').launch({headless:true,args:['--no-proxy-server','--disable-background-networking']});t.after(()=>browser.close());
 const page=(await browser.pages())[0];await page.setContent('<div id="box"><select id="srvSessionRhythmEnabled"><option value="0">No</option><option value="1">Yes</option></select><div id="srvSessionRhythmFields"></div></div>');
 await page.addScriptTag({content:'const box=document.getElementById("box");const virtusEngineEl={},cadastroProxyEl={},virtusProxyEl={},publishWithProxyEl={},dailyModeEl={};'+source+';window.readRhythm=readSessionRhythm;window.controls=sessionFields;window.enabled=sessionEnabledEl;for(const [k,,v]of sessionSpec)controls[k].value=k==="peakWindows"?"":typeof v==="boolean"?(v?"1":"0"):String(v);'});
 const initial=await page.evaluate(()=>{enabled.value='1';controls.peakEnabled.value='1';controls.peakWindows.value='08:00-12:00\n17:00-19:00';
  controls.restAfterRobe.value='1';controls.afterRobeOpenMinMinutes.value='0';return readRhythm();});
 const config=require('./serverConfig').buildNormalizedConfig({virtus:{sessionRhythm:initial}});
 assert.deepEqual(config.virtus.sessionRhythm,initial);assert.equal(initial.openMinMinutes,20);assert.equal(initial.beforeRobeRestMaxMinutes,40);
 assert.equal(initial.nightEnabled,true);assert.equal(initial.peakWindows.length,2);
 assert.equal(initial.restAfterRobe,true);assert.equal(initial.afterRobeOpenMinMinutes,0);
 await assert.rejects(page.evaluate(()=>{controls.peakWindows.value='invalid';readRhythm();}),/Faixa de pico/);
 // Verify every inline script remains parseable after editing the modal.
 for(const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi))if(match[1].trim())new vm.Script(match[1]);
});
