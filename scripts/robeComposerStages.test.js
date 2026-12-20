'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
test('mede Avançar e Publicar separadamente e preserva ordem do fluxo',async()=>{
 const source=fs.readFileSync(path.join(__dirname,'robe.js'),'utf8'),a=source.indexOf('async function clickFlowExactRetry('),b=source.indexOf('// --- O PATCH PRINCIPAL',a);
 const events=[],clicks=[],actions=[{kind:'avancar',handle:'next'},{kind:'publicar',handle:'publish'}];let n=0;
 const rail={trafficSnapshot:()=>({proxyUp:n++,proxyDown:100})};
 const run=vm.runInNewContext(source.slice(a,b)+'\nclickFlowExactRetry',{require:id=>id==='./uiCadence'?{pause:async()=>{}}:require(id),dismissListingError:async()=>{},dismissOpenListbox:async()=>{},findFooterAction:async()=>actions.shift(),clickOnce:async(_p,h)=>clicks.push(h),sleep:async()=>{},stepLog:{appendJSONL:(_n,_f,row)=>events.push(row)}});
 const result=await run({browser:()=>({__ctRobeRail:rail}),url:()=>'/create',waitForFunction:async()=>({dispose:async()=>{}})},'fixture');
 assert.deepEqual(clicks,['next','publish']);assert.equal(result.publishClicked,true);
 const stages=events.filter(e=>e.step==='composer_stage_ready');
 assert.deepEqual(stages.map(e=>e.action),['avancar','publicar']);assert.equal(stages[1].sequence[0],'avancar');assert.equal(stages[0].traffic.proxyUp,0);assert.equal(stages[1].traffic.proxyUp,1);
 assert.equal(events.find(e=>e.step==='publish_click_attempt').advanced,true);
});

test('a single enabled footer below the viewport can be scrolled into view and clicked',async()=>{
 const source=fs.readFileSync(path.join(__dirname,'robe.js'),'utf8');
 const finder=source.slice(source.indexOf('function robeButtonCanon('),source.indexOf('async function findEnabledButton('));
 const click=source.slice(source.indexOf('async function clickOnce('),source.indexOf('async function openAccountWorkPage('));
 const run=vm.runInNewContext(finder+click+'\n({findFooterAction,clickOnce})',{require,sleep:ms=>new Promise(r=>setTimeout(r,ms))});
 const browser=await require('puppeteer').launch({headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage();
  await page.setContent(`
    <section inert><button onclick="window.wrong=true">Publicar</button></section>
    <button disabled>Publicar</button>
    <div style="height:2000px"></div>
    <button id="next" aria-label="Próxima etapa do formulário" onclick="window.advanced=true">Avançar</button>`);
  const target=await run.findFooterAction(page,1000);
  assert.equal(target?.kind,'avancar');
  await run.clickOnce(page,target.handle);
  assert.equal(await page.evaluate(()=>window.advanced===true && window.wrong!==true),true);
 }finally{await browser.close()}
});
