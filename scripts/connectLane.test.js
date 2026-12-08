'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'connectLane.js'),'utf8');
function setup({virtus=true,cadastro=true,robe=true,strict=true,armed=true,env='',broken=false}={}){
 const touches=[],config={virtus:{proxyEnabled:virtus},cadastro:{proxyEnabled:cadastro},robe:{publishWithProxy:robe}};
 const disk={existsSync:()=>true,readFileSync:()=>JSON.stringify({armed,pid:123,ts:Date.now()}),mkdirSync(){touches.push('mkdir')},openSync(){touches.push('lock');throw Error('legacy_mutex_busy')},appendFileSync(){},unlinkSync(){touches.push('unlink')}};
 const context={module:{exports:{}},process:{env:{CONNECT_LANE:env},pid:123,kill(){}},__dirname,Date,Promise,setTimeout,require:name=>{
  if(name==='fs')return disk;if(name==='path')return path;
  if(name==='./gatewayProxy.js')return{isStrictProxyRequired:()=>strict};
  if(name==='./serverConfig')return{readServerConfigEffective:()=>{if(broken)throw Error('config_unavailable');return config}};
  if(name==='./provisionAudit.js')return{append(){}};throw Error('unexpected_dependency:'+name);
 }};vm.runInNewContext(source,context);return{lane:context.module.exports,config,touches};
}
test('CT chairs replace the old host mutex only when all three flows use independent proxies',async()=>{
 const {lane,touches}=setup();assert.equal(lane.isEnabled(),false);assert.equal(lane.isHeld(),false);
 const handle=await lane.acquire({kind:'chrome_boot'});assert.equal(handle.skipped,true);let ran=0;
 assert.equal(await lane.withHeavyNav({kind:'delta_boot_goto'},async()=>++ran),1);await lane.release(handle);
 assert.deepEqual(touches,[]);assert.equal(lane.bootSnapshot().independentProxyFlows,true);
});
test('mixed routing retains the legacy gateway mutex',()=>{
 for(const option of [{virtus:false},{cadastro:false},{robe:false}]){const {lane}=setup(option);assert.equal(lane.isEnabled(),true);assert.equal(lane.isHeld(),true)}
});
test('unknown configuration cannot disable a required gateway mutex',()=>{assert.equal(setup({broken:true}).lane.isEnabled(),true)});
test('explicit legacy enable and disable are preserved',()=>{
 assert.equal(setup({env:'1'}).lane.isEnabled(),true);assert.equal(setup({env:'0',robe:false}).lane.isEnabled(),false);
});
test('direct network stays unlocked while an armed mixed proxy host keeps its lane',()=>{
 assert.equal(setup({virtus:false,strict:false,armed:false}).lane.isEnabled(),false);
 assert.equal(setup({virtus:false,strict:false,armed:true}).lane.isEnabled(),true);
});
test('routing changes take effect without deleting or reusing a legacy lock',()=>{
 const {lane,config,touches}=setup();assert.equal(lane.isEnabled(),false);
 config.cadastro.proxyEnabled=false;assert.equal(lane.isEnabled(),true);
 config.cadastro.proxyEnabled=true;assert.equal(lane.isEnabled(),false);assert.equal(lane.isHeld(),false);assert.deepEqual(touches,[]);
});
