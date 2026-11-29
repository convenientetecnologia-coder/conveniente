'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),nav=require('./finalCollectNavigation');
const id='123456789012345',url='https://www.facebook.com/messages/t/'+id+'/';
test('final read targets exact account conversation URL and rejects lookalike hosts, other chats, stale deadline and human hold',async()=>{
 assert.equal(nav.matches(url,id),true);for(const u of ['https://evilfacebook.com/messages/t/'+id,'https://facebook.com.evil.test/messages/t/'+id,'https://facebook.com/messages/t/999999999999999/'])assert.equal(nav.matches(u,id),false);
 const page={__virtusDeltaHumanHold:true};await assert.rejects(nav.open(page,{target:id,expiresAt:Date.now()+10000}),/human_hold/);await assert.rejects(nav.open({}, {target:id,expiresAt:Date.now()-1}),/expired/);
});
test('already loaded target is reused without reload; broken inbox navigates only once with an existing healthy chair',async()=>{
 let current=url,ready=true,calls=0,proofs=0;const page={url:()=>current,evaluate:async()=>ready,goto:async(u,opts)=>{assert.ok(opts.timeout<=15000);calls++;current=u}};
 const opts={target:id,expiresAt:Date.now()+38000,urls:[url],assertLease:()=>proofs++};assert.equal((await nav.open(page,opts)).navigated,false);assert.equal(calls,0);
 ready=false;current='https://facebook.com/messages/';assert.equal((await nav.open(page,opts)).navigated,true);assert.equal(calls,1);assert.ok(proofs>=3);
 await assert.rejects(nav.open(page,{...opts,assertLease:()=>{throw Error('no_chair')}}),/no_chair/);assert.equal(calls,1);
});
test('conversation proof ignores an unrelated busy sidebar but rejects loading target and offline page in a real browser',async()=>{
 const puppeteer=require('puppeteer'),browser=await puppeteer.launch({headless:true,args:['--no-sandbox']});
 try{const page=await browser.newPage();await page.setRequestInterception(true);page.on('request',r=>r.respond({status:200,contentType:'text/html',body:'<aside aria-busy="true">Loading inbox</aside><main role="main"><div role="grid"><div role="row"><span dir="auto">Customer detail</span></div></div></main>'}));await page.goto(url);assert.equal(await page.evaluate(nav.inspect,id),true);assert.equal(await page.evaluate(nav.inspect,'999999999999999'),false);
 await page.evaluate(()=>document.querySelector('[role="grid"]').setAttribute('aria-busy','true'));assert.equal(await page.evaluate(nav.inspect,id),false);
 await page.evaluate(()=>{document.querySelector('[role="grid"]').removeAttribute('aria-busy');document.body.append(' Sem conexão com a internet')});assert.equal(await page.evaluate(nav.inspect,id),false);
 }finally{await browser.close()}
});
