'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),vm=require('vm');
const source=fs.readFileSync(require.resolve('./robe'),'utf8');
const take=(from,to)=>source.slice(source.indexOf(from),source.indexOf(to,source.indexOf(from)));
test('a reused Next node becoming Publish during readiness cannot be clicked without the publish hooks',async()=>{
 const browser=await require('puppeteer').launch({headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage();await page.setContent('<button aria-label="Avançar" onclick="window.clicks=(window.clicks||0)+1">Avançar</button>');
  const click=vm.runInNewContext(take('async function clickOnce(','async function openAccountWorkPage(')+';clickOnce',{
   require:name=>name==='./interactionReadiness'?{waitElement:async(p,h)=>{
    await p.evaluate(el=>{el.setAttribute('aria-label','Publicar');el.textContent='Publicar'},h);
    return {ok:true};
   }}:require(name)
  });
  const handle=await page.$('button');
  const result=await click(page,handle,'avancar');
  assert.equal(await page.evaluate(()=>window.clicks||0),0);
  assert.equal(result.clicked,false);assert.equal(result.actualKind,'publicar');
  const published=await click(page,handle,'publicar');
  assert.equal(published.clicked,true);assert.equal(await page.evaluate(()=>window.clicks),1);
 }finally{await browser.close()}
});
test('a historical seller error never closes the creation dialog',async()=>{
 const browser=await require('puppeteer').launch({headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage();
  const dismiss=vm.runInNewContext(take('async function dismissListingError(','async function forensicScreenshot(')+';dismissListingError',{sleep:async()=>{}});
  await page.setContent('<main>Ocorreu um erro no classificado antigo</main><div role="dialog"><input aria-label="Título"><button onclick="window.closedEditor=true">Fechar</button></div>');
  assert.equal(await dismiss(page),false);assert.equal(await page.evaluate(()=>!!window.closedEditor),false);
  await page.setContent('<div role="dialog"><h2>Ocorreu um erro</h2><button onclick="window.closedWarning=true">Fechar</button></div>');
  assert.equal(await dismiss(page),true);assert.equal(await page.evaluate(()=>!!window.closedWarning),true);
 }finally{await browser.close()}
});
test('a video input before the image input cannot receive the photo',async()=>{
 const browser=await require('puppeteer').launch({headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage();await page.setContent('<input type="file" accept="video/*" id="video"><input type="file" accept="image/*" id="photo">');
  const find=vm.runInNewContext(take('async function findFileInputInFrame(','async function findFileInputEverywhere(')+';findFileInputInFrame');
  const input=await find(page);assert.equal(await input.evaluate(el=>el.id),'photo');
 }finally{await browser.close()}
});
test('a changed Next button is rediscovered before any click, without duplicate advance or unarmed publish',async()=>{
 const changes=[],rows=[];let lookups=0,proofs=0,armed=0;
 const clickFlow=vm.runInNewContext(take('async function clickFlowExactRetry(','// --- O PATCH PRINCIPAL')+';clickFlowExactRetry',{
  require:id=>id==='./uiCadence'?{pause:async()=>{}}:require(id),
  dismissListingError:async()=>false,dismissOpenListbox:async()=>{},findFooterAction:async()=>({kind:++lookups===1?'avancar':'publicar',handle:{dispose:async()=>{}}}),
  clickOnce:async(_page,_handle,expected)=>{changes.push(expected);return expected==='avancar'?{clicked:false,actualKind:'publicar'}:{clicked:true,actualKind:'publicar'}},
  sleep:async()=>{},stepLog:{appendJSONL:(_name,_flow,row)=>rows.push(row)}
 });
 const page={browser:()=>({}),url:()=>'/create',waitForFunction:async()=>({dispose:async()=>{}})};
 const result=await clickFlow(page,'fixture',{onBeforePublish:async()=>{proofs++},onPublishClick:async()=>{armed++},maxSteps:3});
 assert.deepEqual(changes,['avancar','publicar']);assert.deepEqual(Array.from(result.sequence),['publicar']);
 assert.equal(proofs,1);assert.equal(armed,1);assert.equal(result.publishClicked,true);
 assert.ok(rows.some(r=>r.step==='composer_action_changed'));
});
