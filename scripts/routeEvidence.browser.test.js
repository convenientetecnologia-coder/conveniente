'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createNavigationFlow,formEvidence}=require('./robeNavigationFlow');
const baseUrl='https://www.facebook.com';
const item='/marketplace/create/item';
test('the completed form event distinguishes direct, retry, menu, repair and failed readiness',()=>{
 const via={flow:2,fallback:false};
 const event=(route,ready=true,repair=false)=>formEvidence(route,ready,repair);
 assert.equal(event(via).result,'menu');
 assert.equal(event({...via,fallback:true}).result,'fallback');
 assert.equal(event({flow:7,fallback:false}).result,'direct');
 assert.equal(event({retry:true}).result,'retry');
 assert.equal(event(via,true,true).result,'recovery');
 assert.equal(event(via,false).result,'unconfirmed');
 assert.equal(event(undefined).result,'unconfirmed');
 assert.equal(event({flow:0}).result,'unconfirmed');
 assert.equal(event({flow:4}).result,'unconfirmed');
});

test('functional form destinations in real Chrome including late dialogs, alternate accessible labels and redirects', {timeout:85000},async t=>{
 const b=await require('puppeteer').launch({headless:true,executablePath:require('./fileStore').findChromeStablePath(),args:['--disable-background-networking']});
 try{
  const page=(await b.pages())[0];
  await page.setRequestInterception(true);
  let mode='heading',fallbackCount=0;
  page.on('request',req=>{
   const path=new URL(req.url()).pathname;
   if(!req.isNavigationRequest()||!req.url().startsWith(baseUrl+'/'))return req.abort();
   let html='<style>body{font:16px Arial} button{height:120px;width:200px}</style>';
   const form='<input type="file" accept="image/*"><input aria-label="Título">';
   if(path==='/marketplace')html+='<a href="/marketplace/create">Criar novo classificado</a>';
   else if(path==='/marketplace/create'){
    const disabled='<button disabled>Item para venda</button><a href="https://example.org/marketplace/create/item">Item para venda</a>';
    if(mode==='embedded')html+=form;
    else if(mode==='blocked')html+='<script>history.replaceState({},"","/checkpoint/123");</script>';
    else{
     const button=mode==='heading'?'<button role="menuitem" onclick="go()"><span role="heading">Item para venda</span><span>Um único item</span></button>':mode==='aria'?'<span id="which">Item for sale</span><button aria-labelledby="which" onclick="go()">Descrição</button>':mode==='absent'?'':'<button onclick="go()">Item para venda</button>';
     html+=disabled+'<div role="dialog" id="choices"></div><script>function go(){document.body.innerHTML='+JSON.stringify(form)+';if('+JSON.stringify(mode)+'!=="modal")history.pushState({},"","/marketplace/create/item?ref=fixture");}setTimeout(()=>document.querySelector("#choices").innerHTML='+JSON.stringify(button)+',150)</script>';
    }
   }else if(path===item){fallbackCount++;html+=form;}
   else return req.abort();
   return req.respond({status:200,contentType:'text/html; charset=UTF-8',body:html});
  });
  for(const scenario of ['heading','aria','modal','embedded','absent','blocked']){
   mode=scenario;fallbackCount=0;const events=[];
   let clock=Date.now();
   const f=createNavigationFlow({baseUrl,random:()=>.25,clock:()=>clock,sleep:async ms=>{clock+=ms;await new Promise(resolve=>setTimeout(resolve,2));}});
   const call=f.prePublish(page,{onEvent:x=>events.push(x)});
   if(scenario==='blocked'){
    await assert.rejects(call,/navigation_restricted/);
    assert.equal(fallbackCount,0);continue;
   }
   const result=await call;
   assert.equal(result.fallback,scenario==='absent',scenario);
   assert.equal(fallbackCount,Number(scenario==='absent'),scenario);
   assert.ok(await page.$('input[aria-label="Título"]'),scenario);
   assert.doesNotMatch(JSON.stringify(events),/ref=fixture|example.org|checkpoint\/123/);
   t.diagnostic(scenario+' '+JSON.stringify(events.map(e=>[e.step,e.via,e.atPage])));
  }
 }finally{await b.close();}
});
test('the actual item link opens its own document in the work tab, without leaving a seller page behind the composer', {timeout:55000},async()=>{
 const b=await require('puppeteer').launch({headless:true,executablePath:require('./fileStore').findChromeStablePath(),args:['--disable-background-networking']});
 try{
  const page=(await b.pages())[0], requests=[],events=[];
  await page.setRequestInterception(true);
  page.on('request',req=>{
   if(!req.isNavigationRequest()||!req.url().startsWith(baseUrl+'/'))return req.abort();
   const path=new URL(req.url()).pathname;
   requests.push(path);
   let body='<style>body{font:16px Arial}</style>';
   if(path==='/marketplace')body+='<a href="/marketplace/create">Criar novo classificado</a>';
   else if(path==='/marketplace/create')body+='<main role="main">Painel antigo<button>Publicar</button></main><a href="/marketplace/create/item?ref=fixture" onclick="event.preventDefault();history.pushState({},\'\',this.href);document.body.insertAdjacentHTML(\'beforeend\',\'<div role=dialog>Editor sobreposto</div>\')">Item para venda</a>';
   else if(path===item)body+='<main role="main"><input type="file" accept="image/*"><input aria-label="Título"><input aria-label="Preço"></main>';
   else return req.abort();
   return req.respond({status:200,contentType:'text/html; charset=UTF-8',body});
  });
  let clock=Date.now();
  const flow=createNavigationFlow({baseUrl,random:()=>.25,clock:()=>clock,sleep:async ms=>{clock+=ms;await new Promise(r=>setTimeout(r,2));}});
  const result=await flow.prePublish(page,{onEvent:e=>events.push(e)});
  assert.equal(result.fallback,false);
  assert.deepEqual(requests,['/marketplace','/marketplace/create',item]);
  assert.ok(events.some(x=>x.via==='chooser_document'));
  assert.equal((await require('./robeComposeReady').ensure(page,'before_title')).placement,'first_main');
  assert.equal(await page.$('[role="dialog"]'),null);
  assert.equal((await b.pages()).length,1);
  assert.doesNotMatch(JSON.stringify(events),/ref=fixture/);
 }finally{await b.close()}
});
