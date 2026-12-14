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
