'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const vm=require('node:vm'),fs=require('node:fs');
const src=fs.readFileSync(require.resolve('./robe'),'utf8').replace(/\r/g,'');
test('two advances without Publish cannot count as a publication, even above a seller dashboard',async()=>{
 for(const rail of [null,{backToDirect:async()=>{}}]){
  let cleanup=0;
  const fn=vm.runInNewContext(src.slice(src.indexOf('async function publishAndWatch('),src.indexOf('async function startRobe('))+
   '\npublishAndWatch',{
    PUBLISH_OVERLAY_WATCH_MS:0,attachLimitOverlaySentinel:async()=>{},setupGraphqlPublishWatcher:()=>({cleanup:()=>cleanup++}),
    manifestStore:{read:async()=>({})},require:()=>({setManifestBaseline(){}}),
    clickFlowExactRetry:async()=>({sequence:['avancar','avancar'],publishClicked:false}),stepLog:{appendJSONL(){}}
   });
  const result=await fn({browser:()=>({__ctRobeRail:rail})},'ignored','fixture');
  assert.equal(result.ok,false);assert.equal(result.publishClicked,false);
  assert.equal(result.reason,'publish_click_unconfirmed');assert.equal(result.stopAttempt,true);
  assert.ok(cleanup>=1);
 }
});
test('an inconclusive step stops before the outer retry and never clears the error early',()=>{
 const flow=src.slice(src.indexOf('async function publishAndWatch('),src.indexOf('async function startRobe('));
 assert.doesNotMatch(flow,/clearRobePostError/);
 const loop=src.slice(src.indexOf('pubRes = await publishAndWatch'),src.indexOf("step: 'publish_ok'"));
 assert.ok(loop.indexOf('pubRes?.stopAttempt')>=0&&loop.indexOf('pubRes?.stopAttempt')<loop.indexOf("step: 'publish_not_clicked'"));
 assert.match(loop,/robeRailHandle && pubRes\?\.ok/);
});
test('footer lookup stays inside the active listing dialog and rejects unrelated dialogs',async()=>{
 const part=src.slice(src.indexOf('function robeButtonCanon('),src.indexOf('async function findEnabledButton('));
 const find=vm.runInNewContext(part+'\nfindFooterAction',{sleep:ms=>new Promise(r=>setTimeout(r,ms))});
 const b=await require('puppeteer').launch({headless:true,executablePath:require('./fileStore').findChromeStablePath(),args:['--disable-background-networking']});
 try{
  const page=(await b.pages())[0];
  const behind='<main><button style="position:absolute;top:350px">Publicar</button></main>';
  const modal='<div role="dialog" aria-modal="true" aria-label="Criar novo classificado"><input aria-label="Título"><button>Avançar</button></div>';
  await page.setContent(behind+modal);
  assert.equal((await find(page,900))?.kind,'avancar');
  await page.setContent(behind+'<div role="dialog" aria-modal="true">Aviso de segurança<button>Continuar</button></div>');
  assert.equal(await find(page,350),null);
 }finally{await b.close()}
});
test('only an untouched creation dialog over another main can use the standard editor once',async()=>{
 const b=await require('puppeteer').launch({headless:true,executablePath:require('./fileStore').findChromeStablePath(),args:['--disable-background-networking']});
 try{
  const page=(await b.pages())[0];
  const probe=require('./robeComposeReady').isBlankOverlay;
  const bg='<main role="main">Painel</main>';
  const html='<div role="dialog"><input type="file" accept="image/*" hidden><label>Título<input aria-label="Título"></label><label>Preço<input aria-label="Preço"></label></div>';
  for(const [body,want] of [[bg+html,true],[html,false],[bg+html.replace('aria-label="Título"','aria-label="Título" value="rascunho"'),false],[bg+html+'<div role="dialog">Aviso</div>',false],[bg+html+'<input type="password">',false],[bg+html.replace('<label>Preço','<textarea>rascunho</textarea><label>Preço'),false],[bg+html.replace('role="dialog"','role="main"'),false]]){
   await page.setContent(body);
   assert.equal(await page.evaluate(probe),want);
  }
 }finally{await b.close();}
});

test('overlay recovery is pre-fill only, preserves drafts queued meanwhile and never replays a direct route',async()=>{
 const {normalizeBlankOverlay}=require('./robeComposeReady');
 let writes=0,eligible=true,current='https://www.facebook.com/marketplace/create/item';
 const page={url:()=>current,evaluate:async()=>eligible,goto:async u=>{assert.equal(u,current);writes++}};
 const route={flow:2,fallback:false},open=fn=>fn();
 for(const r of [null,{flow:7,fallback:false},{flow:3,fallback:true},{retry:true}]){
  assert.equal(await normalizeBlankOverlay(page,r,open),false);
 }
 page.__ctMarketplaceComposerRateLimited={ts:1};assert.equal(await normalizeBlankOverlay(page,route,open),false);
 delete page.__ctMarketplaceComposerRateLimited;
 assert.equal(await normalizeBlankOverlay(page,route,fn=>{eligible=false;return fn()}),false);
 eligible=true;
 assert.equal(await normalizeBlankOverlay(page,route,fn=>{current='https://www.facebook.com/checkpoint/';return fn()}),false);
 assert.equal(writes,0);
 current='https://www.facebook.com/marketplace/create/item';
 assert.equal(await normalizeBlankOverlay(page,route,open),true);
 assert.equal(writes,1);
});
