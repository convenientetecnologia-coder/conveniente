'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
test('isolated admission proves IP through its granted chair without depending on geolocation or opening Chrome on proof failure',async()=>{
 const source=fs.readFileSync(require('node:path').join(__dirname,'robeRail.js'),'utf8');
 const fragment=source.slice(source.indexOf('async function openRobeRail('),source.indexOf('\nmodule.exports ='));
 let requested,released=0,offline=0,mainClosed=0;
 const lease={hop:{host:'127.0.0.1',port:4321},close:async()=>released++};
 const browser={pages:async()=>[],isConnected:()=>true,close:async()=>mainClosed++,__ctVirtusProxy:{proxyServer:'127.0.0.1:1234',turn:{rail:{}},openAccountWork:async acquire=>{await acquire({});return {close:async()=>offline++}}}};
 const dependencies={'./manifestStore':{read:async()=>({})},'./accountSecurityGate':{fromFlags:()=>null},'./accountBrowserHost':{requireBrowser:()=>browser},'./carrierV2/accountOperation':{ensureConfig:async()=>{},readConfig:()=>({enabled:true}),begin:async()=>lease}};
 const open=vm.runInNewContext(fragment+'\nopenRobeRail',{Set,AbortController,isolatedProfiles:new Set(),require:key=>{assert.ok(dependencies[key],key);return dependencies[key]},stepLog:{appendJSONL(){}},readExit:x=>x,proveThroughRail:async(port,options)=>{requested={port,options};throw Error('fixture_proof_unavailable')}});
 await assert.rejects(open({nome:'proof-fixture',purpose:'publish'}),/fixture_proof_unavailable/);
 assert.equal(requested.port,1234);assert.equal(requested.options?.target,'ipify');assert.equal(released,1);assert.equal(offline,1);assert.equal(mainClosed,0);
});
