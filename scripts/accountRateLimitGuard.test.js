'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),guard=require('./accountRateLimitGuard'),rate=require('./robeRateLimit');
test('quarantine draws 60-120min, persists once and cannot slide on repeated observations',async()=>{
 const now=Date.now();let m={},closed=0;const browser={},page={browser:()=>browser};
 assert.equal(guard.hydrate(browser,{}),0);assert.equal(browser.__ctVirtusCadenceController.signal.aborted,false);
 const store={update:async(_,fn)=>m=fn(m)},first=guard.trip(page,'a',{now,random:()=>.999999,store,close:async()=>closed++});
 assert.equal(browser.__ctVirtusCadenceController.signal.aborted,true);
 assert(guard.active(browser,now)>=now+rate.MIN_PAUSE_MS);assert.throws(()=>guard.assert(page),/rate_limited/);
 const out=await first;assert(out.durationMs>=rate.MIN_PAUSE_MS&&out.durationMs<=rate.MAX_PAUSE_MS);assert.equal(closed,1);
 assert.equal((await guard.trip(page,'a',{store,close:async()=>closed++})).until,out.until);assert.equal(closed,1);
 const previous=m.robeRateLimitedUntil;rate.apply(m,{now:now+60000,random:()=>0});assert.equal(m.robeRateLimitedUntil,previous);
 const again=await guard.trip(page,'a',{now:previous+1,random:()=>0,store,close:async()=>closed++});
 assert.equal(again.until,previous+1+rate.MIN_PAUSE_MS);assert.equal(closed,2);
});
test('disk failure aborts the running browser and is never reported as persisted success',async()=>{
 const b={};let closed=0;await assert.rejects(guard.trip({browser:()=>b},'b',{store:{update:async()=>{throw Error('disk_failed')}},close:async()=>closed++}),/disk_failed/);assert.equal(closed,1);assert(guard.active(b)>Date.now());assert(guard.forAccount('b',{})>Date.now());
});
test('real DOM: customer quote is ignored, actual restriction aborts and persists without reload',{timeout:30000},async()=>{
 const browser=await require('puppeteer').launch({headless:true,executablePath:require('./fileStore').findChromeStablePath(),args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost']});
 try{
  const page=(await browser.pages())[0];let m={},closes=0;
  await page.setContent('<main><div role="dialog"><h2>Conversa com cliente</h2><div role="grid"><div role="row"><h2>Você está bloqueado temporariamente</h2></div></div></div><iframe srcdoc="&lt;div role=dialog&gt;Você está bloqueado temporariamente&lt;/div&gt;"></iframe></main>');
  await page.evaluate(()=>{const node=document.createElement('div');node.style.opacity='0';node.innerHTML='<h2>Você está bloqueado temporariamente</h2>';document.body.append(node)});
  await guard.install(page,'fixture',{random:()=>0,store:{update:async(_,fn)=>m=fn(m)},close:async()=>closes++});
  await new Promise(r=>setTimeout(r,120));assert.equal(closes,0);
  await page.evaluate(()=>{const d=document.createElement('div');d.setAttribute('role','dialog');d.textContent='Você está temporariamente bloqueado';document.body.append(d)});
  await new Promise(r=>setTimeout(r,180));assert.equal(closes,1);assert.equal(m.accountRateLimitPolicyVersion,2);assert(m.robeRateLimitedUntil>=Date.now()+rate.MIN_PAUSE_MS-2000);
  assert.throws(()=>require('./interactionLease').assert(page),/account_rate_limited/);
 }finally{await browser.close();}
});
