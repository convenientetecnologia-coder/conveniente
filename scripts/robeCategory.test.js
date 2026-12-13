'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{wait}=require('./robeCategory');
test('slow control readiness waits instead of clicking prematurely; deadline and lost lease stop work',async()=>{
 let clock=0,probes=0;const page={browser:()=>({})};assert.equal(await wait(page,async()=>++probes>=100,{clock:()=>clock,pause:async ms=>clock+=ms,timeoutMs:120000}),true);assert.ok(clock>=49000);
 clock=0;assert.equal(await wait(page,async()=>false,{clock:()=>clock,pause:async ms=>clock+=ms,timeoutMs:1000}),false);
 const bad={browser:()=>({__ctRobeRail:{operationSnapshot:()=>({healthy:false})}})};await assert.rejects(wait(bad,async()=>{throw Error('browser_must_not_be_touched')}),/proxy_unhealthy/);
 const expired={browser:()=>({__ctIsolatedFlow:{deadlineAt:Date.now()-1}})};assert.equal(await wait(expired,async()=>{throw Error('expired_must_not_click')}),false);
});

test('lost initial combo click is retried only when explicitly closed',async()=>{
 const browser=await require('puppeteer').launch({headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage();
  await page.setContent(`<button id="combo" role="combobox" aria-label="Categoria" aria-expanded="false">Categoria</button><script>window.clicks=0;document.querySelector('#combo').onclick=()=>{if(++clicks===1)return;const c=document.querySelector('#combo');c.setAttribute('aria-expanded','true');const o=document.createElement('button');o.setAttribute('role','option');o.textContent='Diversos';o.onclick=()=>{c.textContent='Diversos';c.setAttribute('aria-expanded','false');o.remove()};document.body.append(o)};</script>`);
  const result=await require('./robeCategory').select(page,{search:false,findCombo:()=>page.$('#combo'),candidates:['Diversos'],applied:()=>page.$eval('#combo',e=>e.textContent==='Diversos')});
  assert.equal(result.ok,true);assert.equal(await page.evaluate(()=>clicks),2);
 }finally{await browser.close()}
});
test('real browser delayed options are selected by DOM without Tab, ArrowDown or premature Enter',async()=>{
 const puppeteer=require('puppeteer'),{select}=require('./robeCategory'),{ensure}=require('./robeComposeReady'),browser=await puppeteer.launch({headless:true,args:['--no-sandbox']});
 try{const page=await browser.newPage();await page.setContent(`<main role="main"><label>Categoria<input aria-label="Categoria" role="combobox" type="search"></label><label>Condição<button id="condition" role="combobox">Condição</button></label></main><script>window.keys=[];document.addEventListener('keydown',e=>keys.push(e.key));document.querySelector('input').oninput=()=>{setTimeout(()=>{const b=document.createElement('div');b.setAttribute('role','option');b.textContent='Diversos';b.onclick=()=>{document.querySelector('input').value='Diversos';b.remove();};document.querySelector('main').append(b)},1200)};document.querySelector('#condition').onclick=()=>setTimeout(()=>{const b=document.createElement('div');b.setAttribute('role','radio');b.textContent='Novo';b.onclick=()=>{document.querySelector('#condition').textContent='Condição Novo';b.remove()};document.querySelector('main').append(b)},1500);</script>`);
 await ensure(page,'before_category');const category=await select(page,{findCombo:()=>page.$('input'),applied:()=>page.$eval('input',e=>e.value==='Diversos')});assert.equal(category.value,'Diversos');
 const condition=await select(page,{search:false,findCombo:()=>page.$('#condition'),candidates:['Novo'],applied:()=>page.$eval('#condition',e=>e.textContent.includes('Novo'))});assert.equal(condition.value,'Novo');
 assert.equal((await page.evaluate(()=>keys)).some(k=>['Tab','ArrowDown','Enter'].includes(k)),false);
 }finally{await browser.close()}
});

test('condition uses its own popup and compares the applied value exactly', async () => {
 const fields = require('./robeCategory');
 const browser = await require('puppeteer').launch({headless:true,args:['--no-sandbox']});
 try {
  const page = await browser.newPage();
  await page.setContent(`
    <button id="other" role="option" onclick="window.wrong = true">Novo</button>
    <button id="condition" aria-label="Condição" aria-haspopup="menu" aria-controls="condition-options" aria-expanded="false">Condição</button>
    <div id="condition-options" role="menu" hidden>
      <button id="used" role="menuitemradio" aria-label="Usado — estado de novo"><span aria-hidden="true">✓</span></button>
    </div>
    <script>
      const control = document.querySelector('#condition');
      const popup = document.querySelector('#condition-options');
      control.onclick = () => setTimeout(() => { popup.hidden = false; control.setAttribute('aria-expanded','true'); }, 100);
      document.querySelector('#used').onclick = () => {
        popup.hidden = true;
        control.textContent = 'Condição Usado — estado de novo';
        control.setAttribute('aria-expanded','false');
      };
    </script>`);
  const result = await fields.select(page,{
    field:'condition',search:false,candidates:['Novo','Usado - estado de novo'],
    findCombo:()=>fields.findCombo(page,'Condição'),applied:value=>fields.conditionApplied(page,value)
  });
  assert.equal(result.value,'Usado - estado de novo');
  assert.equal(await fields.conditionApplied(page,'Novo'),false);
  assert.equal(await page.evaluate(()=>Boolean(window.wrong)),false);
 } finally { await browser.close(); }
});

test('a condition combobox that stays closed after pointer click opens from verified focus', async () => {
 const fields = require('./robeCategory');
 const browser = await require('puppeteer').launch({headless:true,args:['--no-sandbox']});
 try {
  const page = await browser.newPage();
  for (const key of ['ArrowDown','Enter']) {
  await page.setContent(`
    <button id="category" aria-label="Categoria" tabindex="0">Diversos</button>
    <label id="condition" role="combobox" tabindex="0" aria-expanded="false" aria-controls="conditions">Condição</label>
    <div id="conditions" role="listbox" hidden><button id="new" role="option">Novo</button></div>
    <script>(() => {
      window.actions = [];
      const field = document.querySelector('#condition');
      const popup = document.querySelector('#conditions');
      field.onclick = () => actions.push('pointer');
      field.onkeydown = event => {
        if (event.key !== '${key}' || document.activeElement !== field) return;
        actions.push('focused-open');
        field.setAttribute('aria-expanded', 'true');
        popup.hidden = false;
      };
      document.querySelector('#new').onclick = () => {
        actions.push('option');
        field.textContent = 'Condição Novo';
        field.setAttribute('aria-expanded', 'false');
        popup.hidden = true;
      };
    })();</script>`);
  const result = await fields.select(page,{
    field:'condition',search:false,candidates:['Novo'],
    findCombo:()=>fields.findCombo(page,'Condição'),applied:value=>fields.conditionApplied(page,value)
  });
  assert.equal(result.value,'Novo');
  assert.equal(result.method,key==='ArrowDown'?'visible_option_confirmed_focus_arrow_down':'visible_option_confirmed_focus_enter');
  assert.deepEqual(await page.evaluate(()=>actions),['pointer','focused-open','option']);
  }
 } finally { await browser.close(); }
});
