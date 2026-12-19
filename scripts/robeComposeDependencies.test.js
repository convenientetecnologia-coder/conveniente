'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const details=require('./robeFormDetails');
test('description missing with no details button prepares its required category exactly once', {timeout:45000},async()=>{
 const browser=await require('puppeteer').launch({headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage();
  await page.setContent('<form><input aria-label="Título"><button id="category" type="button">Categoria</button><section id="fields"></section></form>');
  await page.$eval('#category',element=>element.addEventListener('click',()=>{
   window.categoryClicks=(window.categoryClicks||0)+1;
   document.querySelector('#fields').innerHTML='<textarea aria-label="Descrição"></textarea>';
  }));
  browser.__ctIsolatedFlow={proxyRequired:false,deadlineAt:Date.now()+2500};
  let prepared=0;
  const result=await details.ensureField(page,'Descrição',{timeoutMs:2000,prepareCategory:async()=>{
   prepared++;await page.click('#category');return true;
  }});
  assert.equal(result.ok,true);assert.equal(prepared,1);
  assert.equal(await page.evaluate(()=>window.categoryClicks),1);
 }finally{await browser.close()}
});

for(const expanded of [false,true])test('category is not forced when description '+(expanded?'is behind details':'is already visible'),{timeout:45000},async()=>{
 const browser=await require('puppeteer').launch({headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage();
  await page.setContent('<form><input aria-label="Título">'+(expanded?'<button type="button" aria-expanded="false" onclick="this.setAttribute(\'aria-expanded\',\'true\');document.querySelector(\'section\').hidden=false">Mais detalhes</button>':'')+
   '<section '+(expanded?'hidden':'')+'><textarea aria-label="Descrição"></textarea></section></form>');
  const result=await details.ensureField(page,'Descrição',{timeoutMs:20000,prepareCategory:()=>{throw Error('category_must_not_be_moved')}});
  assert.equal(result.ok,true);assert.equal(result.expandClicks,expanded?1:0);
 }finally{await browser.close()}
});

test('the real shuffled composer prepares category once when description is first and absent', {timeout:60000}, async()=>{
 const fs=require('fs'),path=require('path'),vm=require('vm'),createRequire=require('module').createRequire;
 const filename=path.join(__dirname,'robe.js'),source=fs.readFileSync(filename,'utf8');
 const a=source.indexOf('    const photoSize = ',source.indexOf('async function startRobe(')),b=source.indexOf('    // LOCALIZAÇÃO',a);
 const wa=source.indexOf('async function waitBeforeComposeAction('),wb=source.indexOf('// PATCH MILITAR',wa);
 const browser=await require('puppeteer').launch({headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage();
  await page.setContent('<form><label>Título<input aria-label="Título"></label><label>Preço<input aria-label="Preço"></label><button id="category" role="combobox" type="button" aria-label="Categoria">Categoria</button><button role="combobox" type="button" aria-label="Condição">Condição</button><section id="details"></section></form>');
  await page.$eval('#category',element=>element.addEventListener('click',()=>{window.categoryClicks=(window.categoryClicks||0)+1;document.querySelector('#details').innerHTML='<textarea aria-label="Descrição"></textarea>'}));
  browser.__ctIsolatedFlow={proxyRequired:false,deadlineAt:Date.now()+120000};
  const rows=[],calls=[],nativeRequire=createRequire(filename),logger={appendJSONL:(_name,_flow,row)=>rows.push(row)};
  const wait=vm.runInNewContext(source.slice(wa,wb)+';waitBeforeComposeAction',{require:nativeRequire,stepLog:logger,sleep:async()=>{},Date,Math});
  let draw=0;
  const context={page,nome:'test',attId:'test',composePlan:null,batchPolicy:require('./robeBatchPolicy'), serverConfig:{readServerConfigEffective:()=>({robe:{}})}, fotoUploaded:false,fotoNome:'test.png',fotoPath:'test.png',postingSize:'M',pick:{usedScope:'m'},
   pickRandomItemTitulo:()=> 'Título',robeNavigationFlow:require('./robeNavigationFlow').createNavigationFlow({random:()=>draw++===0?0:.9999}),
   waitBeforeComposeAction:wait,sleep:async()=>{},jitter:()=>0,stepLog:logger,
   findFileInputEverywhere:async()=>({uploadFile:async()=>calls.push('photos')}),preencherTitulo:async()=>calls.push('title'),preencherPreco:async()=>calls.push('price'),
   selecionarCategoriaMoveis:async()=>{calls.push('category');await page.click('#category');return{value:'Móveis',method:'fixture'}},
   selecionarCondicaoNovo:async()=>{calls.push('condition');return{value:'Novo'}},_assertCategoriaApplied:async()=>true,
   preencherDescricaoItem:async(_page,expected)=>{assert.ok(await page.$('textarea'));if(!expected)calls.push('description');return{ok:true,value:'Texto selecionado',len:17,typed:!expected}},
   require:name=>name==='./robePhotoProcessor'?{withPreparedPhoto:async(source,use)=>use({absPath:source})}:name==='./photoUpload'?{watchPhotoUpload:()=>({wait:async()=>({ok:true}),cancel(){}})}:name==='./robeCategory'?{conditionApplied:async()=>true}:nativeRequire(name)};
  await vm.runInNewContext('(async()=>{'+source.slice(a,b)+'})()',context);
  assert.equal(rows.find(row=>row.step==='compose_field_order').order[0],'description');
  assert.ok(calls.indexOf('category')<calls.indexOf('description'));
  assert.equal(calls.filter(field=>field==='category').length,1);
  assert.equal(await page.evaluate(()=>window.categoryClicks),1);
  assert.ok(rows.some(row=>row.step==='optional_field_dependency'));
  assert.ok(rows.some(row=>row.step==='compose_field_already_completed'&&row.field==='category'));
 }finally{await browser.close()}
});
