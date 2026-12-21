'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const ready=require('./robeComposeReady');
const {readDirect}=require('./virtusInboxRoute');
const {create}=require('./virtusDirectScheduler');
const {EventEmitter}=require('node:events');

test('a routed editor may be a sibling of the old main or a modal; only actual controls count',async t=>{
 const browser=await require('puppeteer').launch({headless:true,executablePath:require('./fileStore').findChromeStablePath(),args:['--disable-background-networking']});
 try{
  const page=(await browser.pages())[0];
  const fields='<input type=file accept="image/*" hidden><input aria-label="Título"><label>Preço<input></label><button role="combobox">Categoria</button><button aria-haspopup="menu" aria-label="Condição">Escolha</button><textarea placeholder="Descrição"></textarea><input aria-label="Localização">';
  const old='<section role="main"><input placeholder="Pesquisar"><div role="progressbar">Aguarde</div></section>';
  for(const [name,html] of [
   ['panel',old+'<section role="main">'+fields+'</section>'],
   ['dialog',old+'<section role="dialog">'+fields+'</section>'],
   ['side',old+'<aside>'+fields+'</aside>'],
   ['plain','<main role="main">'+fields+'</main>']
  ])await t.test(name,async()=>{
   await page.setContent('<style>body{font:16px Arial}</style>'+html);
   assert.equal((await page.evaluate(require('./composerReadiness').inspect,{})).ready,true);
   for(const f of ['title','price','category','condition','description','location','upload','publish']){
    assert.equal(await page.evaluate(ready.inspect,'before_'+f),true,f);
   }
  });
  for(const [name,html] of [
   ['hidden','<main role=main aria-hidden=true>'+fields+'</main>'],
   ['loading','<main role=main>'+fields+'<div role="progressbar">Carregando</div></main>'],
   ['disabled','<main role=main><input disabled aria-label="Título"></main>'],
   ['duplicate','<main role=main>'+fields+fields+'</main>'],
   ['label without control','<main role=main><label>Título</label></main>'],
   ['unrelated modal','<main role=main>'+fields+'</main><div role="dialog" aria-modal="true">Aviso</div>']
  ])await t.test(name,async()=>{
   await page.setContent(html);
   assert.equal(await page.evaluate(ready.inspect,'before_title'),false);
  });
 }finally{await browser.close()}
});
test('missing Marketplace folder does not prove an empty list',async()=>{
 const read=await readDirect({page:{url:()=> 'https://www.facebook.com/messages/'},prepare:async()=>({ok:true,state:'marketplace_absent',readiness:{ready:true}}),pending:async()=>({known:false,pending:true})});
 assert.equal(read.ready,false);assert.equal(read.reason,'marketplace_absent');
});
test('persistent route drift limits repeat navigation until an actual read; new drift after a read recovers immediately',async()=>{
 const browser=new EventEmitter();browser.isConnected=()=>true;
 let now=5000000,reads=false;const calls=[],events=[];
 const api=create({clock:()=>now,readState:()=>({}),saveState(){},setTimer:()=>({}),clearTimer(){},onEvent:e=>events.push(e)});
 const visit=api.attach({nome:'a',browser,routeLost:()=>!reads,probe:async()=>reads?{ready:true,pending:true}:{ready:false,needsRoute:true,reason:'messages_route_lost'},
  navigate:async()=>{calls.push(now);return {ok:true}},close:async()=>assert.fail('unexpected close')});
 for(let i=0;i<=8;i++){await visit.tick();now+=60000;}
 assert.deepEqual(calls.map(x=>(x-5000000)/60000),[0,2,6]);
 assert.equal(events.some(x=>x.event==='direct_virtus_route_checked'),false);
 reads=true;await visit.tick();now+=60000;reads=false;await visit.tick();
 assert.equal(calls.length,4);
 assert.equal(events.filter(x=>x.event==='direct_virtus_route_checked').length,1);
});
