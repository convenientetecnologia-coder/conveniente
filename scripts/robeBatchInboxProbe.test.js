'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),http=require('node:http');
const {probe}=require('./robeBatchInboxProbe');
test('production defaults create the observation tab through the existing account identity helper',async()=>{
 const fs=require('node:fs'),vm=require('node:vm'),calls=[],browser={newPage:()=>assert.fail('raw page creation bypasses account identity')};
 const page={isClosed:()=>false,close:async()=>calls.push('closed')},module={exports:{}};
 vm.runInNewContext(fs.readFileSync(require.resolve('./robeBatchInboxProbe'),'utf8'),{module,Date,Math,Error,Promise,setTimeout,clearTimeout,
  require:name=>name==='./interactionLease'?{assert(){}}:name==='./interactionBudget'?{setPageDeadline(){},clearPageDeadline(){}}:
   name==='./accountRateLimitGuard'?{install:async()=>{}}:name==='./browser'?{newPageDaConta:async(b,account,options)=>{assert.equal(b,browser);assert.equal(account,'account');assert.equal(options.tries,1);calls.push('native_account_tab');return page}}:
   assert.fail(name)});
 const result=await module.exports.probe({browser,account:'account',prepare:async()=>({ok:true}),navigate:async()=>{},read:async()=>({known:true,pending:false})});
 assert.equal(result.known,true);assert.equal(result.pending,false);assert.deepEqual(calls,['native_account_tab','closed']);
});
test('a tab created after the observation deadline is closed without navigating it',async()=>{
 let createPage,closed=0,navigated=0;
 const pending=probe({browser:{newPage:()=>new Promise(resolve=>{createPage=resolve})},account:'fixture',deadlineAt:Date.now()+20,createPage:b=>b.newPage(),
  prepare:async()=>({ok:true}),read:async()=>({known:true,pending:false}),navigate:async()=>{navigated++}});
 assert.equal((await pending).reason,'inbox_probe_timeout');
 createPage({close:async()=>{closed++}});await new Promise(setImmediate);
 assert.equal(closed,1);assert.equal(navigated,0);
});
test('a failed owned-tab close forces a safe yield even when the inbox looked empty',async()=>{
 const browser={},page={browser:()=>browser,isClosed:()=>false,close:async()=>{throw Error('fixture_close_failed')},
  exposeFunction:async()=>{},evaluateOnNewDocument:async()=>{},evaluate:async()=>{}};
 browser.newPage=async()=>page;
 const result=await probe({browser,account:'fixture',createPage:b=>b.newPage(),prepare:async()=>({ok:true}),navigate:async()=>{},read:async()=>({known:true,pending:false})});
 assert.equal(result.known,false);assert.equal(result.pending,true);assert.equal(result.reason,'inbox_probe_close_unconfirmed');
});
test('Chrome local DOM: batch probe detects unread messages in the same process and closes only its owned tab',{timeout:45000},async()=>{
 const server=http.createServer((req,res)=>{
  res.setHeader('content-type','text/html; charset=utf-8');
  res.end('<main><div role="grid" aria-label="Marketplace" style="width:400px;height:300px">'+
   (req.url.includes('pending')?'<div aria-label="Mensagem não lida">cliente</div>':'<div>Nenhuma conversa</div>')+'</div></main>');
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 let browser;
 try{
  browser=await require('puppeteer').launch({headless:true,args:['--no-sandbox','--disable-background-networking']});
  const main=(await browser.pages())[0],pid=browser.process().pid;
  await main.setContent('<div id="seller">Anúncio já confirmado</div>');
  for(const pending of [false,true]){
   const result=await probe({browser,account:'fixture',createPage:b=>b.newPage(),prepare:async()=>({ok:true}),
    navigate:(page,timeout)=>page.goto('http://127.0.0.1:'+server.address().port+(pending?'/pending':'/empty'),{timeout})});
   assert.equal(result.known,true);assert.equal(result.pending,pending);
   assert.equal(browser.process().pid,pid);assert.equal((await browser.pages()).length,1);
   assert.equal(await main.$eval('#seller',e=>e.textContent),'Anúncio já confirmado');
  }
  const unknown=await probe({browser,account:'fixture',createPage:b=>b.newPage(),prepare:async()=>{throw Error('fixture_not_ready')},navigate:async()=>{}});
  assert.equal(unknown.known,false);assert.equal(unknown.pending,true);assert.equal((await browser.pages()).length,1);
  const timeout=await probe({browser,account:'fixture',createPage:b=>b.newPage(),deadlineAt:Date.now()+500,prepare:()=>new Promise(()=>{}),navigate:async()=>{}});
  assert.equal(timeout.reason,'inbox_probe_timeout');assert.equal((await browser.pages()).length,1);assert.equal(browser.isConnected(),true);
 }finally{if(browser)await browser.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});
