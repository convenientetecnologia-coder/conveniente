'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {restoreDirect,readDirect}=require('./virtusInboxRoute');
const {inboxPending,create}=require('./virtusDirectScheduler');
const {snapshot}=require('./virtusInboxReady');
test('local Chrome: unread discovery keeps the session hot even after the row clears, then permits a settled rest',{timeout:45000},async()=>{
 const browser=await require('puppeteer').launch({headless:true,executablePath:require('./fileStore').findChromeStablePath(),args:['--disable-background-networking']});
 try {
  const page=(await browser.pages())[0], hits=[];
  await page.setRequestInterception(true);
  page.on('request',req=>{
   if(!req.isNavigationRequest()||!req.url().startsWith('https://www.facebook.com/'))return req.abort();
   const path=new URL(req.url()).pathname;hits.push(path);
   const body=path==='/messages/'?'<div role="grid" aria-label="Marketplace"><div role="row"><a href="/messages/t/1">Conversa</a><span id="unread" aria-label="Não lida">1</span></div></div>':
   '<div role="banner"><a href="/messages/" aria-label="Messenger">Messenger</a></div>';
   return req.respond({status:200,contentType:'text/html; charset=UTF-8',body:'<style>body{font:16px Arial}</style>'+body});
  });
  await page.goto('https://www.facebook.com/');
  await page.evaluate(()=>document.body.insertAdjacentHTML('beforeend','<div role="dialog">Aguardando confirmação</div>'));
  assert.equal((await restoreDirect({page,allowed:()=>true})).ok,false);
  await page.evaluate(()=>document.querySelector('[role="dialog"]').remove());
  let time=1e6,closes=0,checks=0;const events=[];
  const scheduler=create({clock:()=>time,readState:()=>({}),saveState(){},setTimer:()=>({}),clearTimer(){},onEvent:x=>events.push(x)});
  const visit=scheduler.attach({nome:'fixture',browser,
   probe:()=>readDirect({page,prepare:async()=>{checks++;return {ok:true,readiness:await snapshot(page)}},pending:()=>inboxPending(page)}),
   navigate:allowed=>restoreDirect({page,allowed}),close:async()=>{closes++}});
  await visit.tick();assert.equal(checks,0);assert.equal(closes,0);
  assert.deepEqual(hits,['/','/messages/']);
  await visit.tick();assert.equal(checks,1);assert.equal(closes,0);
  assert.equal(events.filter(x=>x.event==='direct_virtus_route_checked'&&x.pending&&x.routeRecovered).length,1);
  await page.evaluate(()=>document.getElementById('unread').remove());
  time+=16000;await visit.tick();assert.equal(closes,0);
  time+=16000;await visit.tick();assert.equal(closes,0);
  assert.equal(scheduler.hotActive('fixture'),true);
  time=scheduler.snapshot('fixture').hotUntil;await visit.tick();assert.equal(closes,0);
  time+=16000;await visit.tick();assert.equal(closes,1);
  assert.equal((await browser.pages()).length,1);
  assert.deepEqual(hits,['/','/messages/']);
 } finally {await browser.close();}
});
