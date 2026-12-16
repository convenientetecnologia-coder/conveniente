'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require('node:path').join(__dirname, 'robeRail.js'), 'utf8');
test('shared work-page helper reuses Aba 1, never navigates or closes Aba 0',async()=>{
 const fragment=source.slice(source.indexOf('async function soleCreatePage('),source.indexOf('const isolatedProfiles'));
 let created=0;const main={url:()=> 'https://www.facebook.com/messages',close:()=>assert.fail('Aba 0'),goto:()=>assert.fail('Aba 0')},work={isClosed:()=>false};
 const browser={__ctRobeRail:{},pages:async()=>[main]};
 const fn=vm.runInNewContext(fragment+'\nsoleCreatePage',{newPageDaConta:async b=>{assert.equal(b,browser);created++;return work}});
 assert.equal(await fn(browser,'fixture'),work);assert.equal(await fn(browser,'fixture'),work);assert.equal(created,1);
});

test('a pre-existing Aba 1 is reused instead of opening Aba 2',async()=>{
 const fragment=source.slice(source.indexOf('async function soleCreatePage('),source.indexOf('const isolatedProfiles'));
 const main={url:()=> 'https://www.facebook.com/messages'},work={url:()=> 'about:blank',isClosed:()=>false},browser={__ctRobeRail:{},pages:async()=>[main,work]};
 const fn=vm.runInNewContext(fragment+'\nsoleCreatePage',{newPageDaConta:()=>assert.fail('third tab')});assert.equal(await fn(browser,'fixture'),work);assert.equal(browser.__ctRobeRail.workPage,work);
});

test('pedido antecipado de liberação mantém a cadeira enquanto o navegador móvel está aberto',async()=>{
 const start=source.indexOf('      async releaseProxy() {'),end=source.indexOf('      async destroy(opts)',start);
 const calls=[];
 const api=vm.runInNewContext('({'+source.slice(start,end)+'})',{proxyRequired:true,api:{backToDirect:async()=>calls.push('direct')},carrierOperation:{close:async()=>calls.push('release')},phoneUsed:false,require});
 await api.releaseProxy();assert.deepEqual(calls,[]);
});
test('failed ID does not block the next renewal stage on the same healthy publish chair',async()=>{
 const start=source.indexOf('      async withStage(kind,action){'),end=source.indexOf('      proxyRequired,',start);
 let snapshot={healthy:true,sent:true,result:'confirmed',stages:{publish:{state:'confirmed'}}};
 const browser={__ctIsolatedFlow:{kind:'publish'}},context={purpose:'publish',cycleBusy:false,carrierOperation:{snapshot:()=>snapshot},browser,activePurpose:'publish',evidence:null,clickTraffic:null,proxyRequired:true,stepLog:{appendJSONL(){}},nome:'fixture',Date,Error};
 const api=vm.runInNewContext('({'+source.slice(start,end)+'})',context);
 context.api=api;
 await assert.rejects(api.withStage('id',async()=>{snapshot={...snapshot,result:'unknown',stages:{...snapshot.stages,identity:{state:'unknown'}}};throw Error('ID timed out')}),/ID timed out/);
 let ran=false;await api.withStage('renew',async()=>{ran=true;assert.equal(browser.__ctIsolatedFlow.kind,'renew')});assert(ran);assert.equal(browser.__ctIsolatedFlow.kind,'publish');
 snapshot={...snapshot,healthy:false};await assert.rejects(api.withStage('virtus',()=>assert.fail('unhealthy action')),/transport_not_healthy/);
 snapshot={healthy:true,sent:true,result:'unknown',stages:{}};await assert.rejects(api.withStage('id',()=>assert.fail('no listing')),/publication_unconfirmed/);
});

function workSelectorFixture() {
  const fragment=source.slice(source.indexOf('async function soleCreatePage('),source.indexOf('const isolatedProfiles'));
  const recorded=[];
  const select=vm.runInNewContext(fragment+'\nsoleCreatePage',{
    newPageDaConta:async browser=>browser.newPage(),
    stepLog:{appendJSONL:(_profile,_stream,record)=>recorded.push(record)}
  });
  return {select,recorded};
}

test('dedicated work leases the single blank tab once for posting, renewal and ID', async()=>{
  for (const purpose of ['publish','renew','id']) {
    const {select,recorded}=workSelectorFixture();
    const main={url:()=> 'about:blank',isClosed:()=>false};
    const browser={__ctNetworkPurpose:'account-work',__ctRobeRail:{purpose},
      pages:async()=>[main],newPage:()=>assert.fail('extra tab')};
    assert.equal(await select(browser,'fixture'),main);
    main.url=()=> 'https://www.facebook.com/marketplace/you/selling';
    assert.equal(await select(browser,'fixture'),main);
    assert.equal(recorded.length,1);
    assert.equal(recorded[0].tabIndex,0);
    assert.equal(recorded[0].purpose,purpose);
  }
});

test('shared Chrome and nonempty primary tabs remain reserved', async()=>{
  for(const [role,url] of [['virtus','about:blank'],['account-work','https://www.messenger.com/'],
    ['account-work','https://www.facebook.com/messages'],['account-work','https://example.org/']]) {
    const {select}=workSelectorFixture();
    const main={url:()=>url,isClosed:()=>false},work={isClosed:()=>false};
    const b={__ctNetworkPurpose:role,__ctRobeRail:{purpose:'publish'},pages:async()=>[main],newPage:async()=>work};
    assert.equal(await select(b,'fixture'),work);
    assert.equal(b.__ctRobeRail.primaryWorkPage,undefined);
  }
});

test('isolated Chrome stays connected on retry and releases the borrowed page on browser close', {timeout:45000},async()=>{
  const {select}=workSelectorFixture();
  const chrome=await require('puppeteer').launch({headless:true,executablePath:require('./fileStore').findChromeStablePath(),args:['--disable-background-networking']});
  try{
    chrome.__ctNetworkPurpose='account-work';
    chrome.__ctRobeRail={purpose:'publish'};
    const main=(await chrome.pages())[0];
    const work=await select(chrome,'fixture');
    assert.equal(work,main);
    await work.setContent('<main>Local test</main>');
    await require('./robeTabHygiene').safeClosePage(work,{reason:'open_create_retry_close'});
    assert.ok(chrome.isConnected()&&!work.isClosed());
    assert.equal(await select(chrome,'fixture'),main);
    assert.equal((await chrome.pages()).length,1);
  }finally{await chrome.close();}
  assert.equal(chrome.isConnected(),false);
});
