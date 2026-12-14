'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const source=fs.readFileSync(require.resolve('./robeRail'),'utf8');
function fixture(){
 const events=[],pages=[],main={url:()=> 'https://www.facebook.com/messages/',isClosed:()=>false,close:async()=>assert.fail('must keep Aba 0')};pages.push(main);
 const browser={_convenienteNome:'account',isConnected:()=>true,pages:async()=>pages.filter(p=>!p.dead),process:()=>({pid:42}),close:async()=>assert.fail('must keep native Chrome')};
 const lease={operationId:'lease',hop:{host:'proxy'},snapshot:()=>({healthy:true}),close:async()=>events.push('release'),confirm:async()=>{},possibleSideEffect:async()=>{}};
 const transport={proxyServer:'127.0.0.1:1234',turn:{state:'online',rail:{trafficSnapshot:()=>({}),bytesToProxy:()=>0}},openAccountWork:async acquire=>{events.push('exclusive');await acquire({signal:new AbortController().signal});return {close:async()=>events.push('offline')}},visitWithinAccountWork:async()=>({ok:true})};browser.__ctVirtusProxy=transport;
 const modules={'./manifestStore':{read:async()=>({nome:'account'})},'./accountSecurityGate':{fromFlags:()=>null},'./accountBrowserHost':{requireBrowser:(n,b)=>{assert.equal(n,'account');assert.equal(b,browser);return b}},'./carrierV2/accountOperation':{ensureConfig:async()=>{},readConfig:()=>({}),begin:async()=>{events.push('acquire');return lease}}};
 let failProof=false;
 const createSource=source.slice(source.indexOf('async function soleCreatePage('),source.indexOf('const isolatedProfiles'));
 const open=vm.runInNewContext(createSource+source.slice(source.indexOf('async function openRobeRail('),source.indexOf('\nmodule.exports'))+';openRobeRail',{
  require:key=>{if(!modules[key])throw Error('unexpected dependency '+key);return modules[key]},isolatedProfiles:new Set(),Set,AbortController,Date,Error,
  stepLog:{appendJSONL(){}},readExit:payload=>payload,proveThroughRail:async()=>{if(failProof)throw Error('proof unavailable');return JSON.stringify({ip:'fixture'})},
  newPageDaConta:async()=>{const p={dead:false,url:()=> 'https://www.facebook.com/marketplace/you/selling/',isClosed(){return this.dead},async close(){this.dead=true;events.push('close-work')}};pages.push(p);return p}
 });
 return {open:purpose=>open({nome:'account',liveBrowser:browser,purpose,cookies:[{name:'xs',value:'must-never-be-injected'}]}),browser,main,pages,events,proofFailure:value=>failProof=value};
}
test('ID and renewal borrow the native Chrome, use Aba 1, and return the chair only after work ends',async()=>{
 for(const purpose of ['id','renew']){
  const f=fixture(),rail=await f.open(purpose);assert.equal(rail.browser,f.browser);assert.equal(rail.workPage,f.pages[1]);assert.equal(f.pages.length,2);
  await rail.releaseProxy();assert.deepEqual(f.events,['exclusive','acquire']);
  await rail.destroy();assert.deepEqual(f.events,['exclusive','acquire','close-work','offline','release']);assert.equal(f.main.isClosed(),false);assert.equal(f.browser.__ctIsolatedFlow,undefined);
 }
});

test('a borrowed existing work tab closes at completion while the original Virtus tab stays open',async()=>{
 const f=fixture();const existing={url:()=> 'https://www.facebook.com/marketplace/you/selling/',isClosed(){return !!this.dead},async close(){this.dead=true;f.events.push('close-work')}};f.pages.push(existing);
 const rail=await f.open('renew');assert.equal(rail.workPage,existing);assert.equal(f.pages.length,2);await rail.destroy();assert.equal(existing.dead,true);assert.equal(f.main.isClosed(),false);
});
test('failed proof releases the work scope without closing the account and permits a subsequent attempt',async()=>{
 const f=fixture();f.proofFailure(true);await assert.rejects(f.open('publish'),/proof unavailable/);assert.deepEqual(f.events,['exclusive','acquire','offline','release']);
 f.proofFailure(false);const rail=await f.open('publish');assert.equal(rail.browser,f.browser);await assert.rejects(f.open('renew'),/flow_busy/);await rail.destroy();
});
test('a failed work-scope cleanup cannot leave a permanent per-account busy flag',async()=>{
 const f=fixture();let failing=true;f.browser.__ctVirtusProxy.openAccountWork=async acquire=>{await acquire({signal:new AbortController().signal});return {close:async()=>{if(failing)throw Error('scope close failed')}}};
 const rail=await f.open('renew');await assert.rejects(rail.destroy(),/scope close failed/);failing=false;await(await f.open('renew')).destroy();
});
