'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
test('isolated admission proves IP through its granted chair without depending on geolocation or opening Chrome on proof failure',async()=>{
 const source=fs.readFileSync(require('node:path').join(__dirname,'robeRail.js'),'utf8');
 const fragment=source.slice(source.indexOf('async function openRobeRail('),source.indexOf('\nmodule.exports ='));
 let flipped,requested,released=0,closed=0;
 const rail={listen:async()=>1234,flip:hop=>flipped=hop,close:async()=>closed++};
 const lease={hop:{host:'127.0.0.1',port:4321},close:async()=>released++};
 const dependencies={'./manifestStore':{read:async()=>({})},'./accountSecurityGate':{fromFlags:()=>null},'./carrierV2/accountOperation':{ensureConfig:async()=>{},readConfig:()=>({enabled:true}),begin:async()=>lease}};
 const open=vm.runInNewContext(fragment+'\nopenRobeRail',{Set,AbortController,isolatedProfiles:new Set(),createSwitch:()=>rail,require:key=>{assert.ok(dependencies[key],key);return dependencies[key]},stepLog:{appendJSONL(){}},proveThroughRail:async(port,options)=>{requested={port,options};throw Error('fixture_proof_unavailable')},closeIsolatedBrowser:async browser=>assert.equal(browser,null)});
 await assert.rejects(open({nome:'proof-fixture',purpose:'publish'}),/fixture_proof_unavailable/);
 assert.deepEqual(flipped,lease.hop);assert.equal(requested.port,1234);assert.equal(requested.options?.target,'ipify');assert.equal(released,1);assert.equal(closed,1);
});
