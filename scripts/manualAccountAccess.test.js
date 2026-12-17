'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),vm=require('vm');
const source=fs.readFileSync(require.resolve('./worker'),'utf8'),policy=require('./manualHumanControl');
function invokeFixture({live=false,fail=false,cancel=false}={}){
 const start=source.indexOf('  async invoke_human({ nome, manualRequested = true }) {'),end=source.indexOf('  /** Renovar classificados',start);
 const browser=()=>({isConnected:()=>true,__ctVirtusProxy:{enterHuman:async()=>{},snapshot:()=>({state:'online'})}});
 const controllers=new Map(live?[['fixture',{browser:browser(),trabalhando:true}]]:[]),calls=[];
 const state={perfis:{fixture:{provisioningResult:{state:'blocked',reason:'captcha_checkpoint'},humanHold:false}}};
 const ctx={process:{pid:1},Date,require,controllers,robeMeta:{},logger:{info(){}},robeQueue:{skip(){}},
  fileStore:{withDesiredFileLockUpdate:async fn=>fn(state)},readJsonFile:()=>state,desiredPath:'fixture',
  isLiveBrowserCtrl:c=>!!c?.browser?.isConnected(),lockProfileAction:async(n,fn)=>fn(),priorityProfileAction:async(n,k,fn)=>fn(),
  activateOnce:async(n,s,o,opts)=>{
   assert.equal(policy.requested(state.perfis.fixture),true,'hold must precede browser launch');calls.push(opts.networkPurpose);
   if(fail)return {ok:false,error:'carrier_unavailable'};
   controllers.set(n,{browser:browser(),trabalhando:false});
   if(cancel)state.perfis.fixture=policy.release(state.perfis.fixture);
   return {ok:true};
  },syncDeltaHumanHoldBrowserGuard:async()=>{},ensureHumanOverlay:async()=>({panelReady:true}),
  snapshotStatusAndWrite:async()=>{},ensureNonBlankEntryPage:async()=>({ok:true}),provisionAudit:{append(){}}};
 const invoke=vm.runInNewContext('({'+source.slice(start,end)+'}).invoke_human',ctx);
 return {invoke,state,controllers,calls};
}
test('explicit invoke opens a closed blocked account with a hold already armed, without clearing the verdict',async()=>{
 for(const live of [false,true]){
  const f=invokeFixture({live}),r=await f.invoke({nome:'fixture'});
  assert.equal(r.ok,true);assert.deepEqual(f.calls,live?[]:['human']);
  assert.equal(f.state.perfis.fixture.provisioningResult.reason,'captcha_checkpoint');
  assert.equal(policy.requested(f.state.perfis.fixture),true);assert.equal(f.controllers.get('fixture').humanControl,true);
 }
});
test('failed opening releases only its own hold and does not report an available browser',async()=>{
 const f=invokeFixture({fail:true});assert.equal((await f.invoke({nome:'fixture'})).error,'carrier_unavailable');
 assert.equal(policy.requested(f.state.perfis.fixture),false);assert.equal(f.state.perfis.fixture.active,false);
 assert.equal(f.state.perfis.fixture.provisioningResult.state,'blocked');
});
test('a concurrent explicit close wins before the queued human action can rearm the browser',async()=>{
 const f=invokeFixture({cancel:true});assert.equal((await f.invoke({nome:'fixture'})).error,'manual_human_canceled');
 assert.equal(policy.requested(f.state.perfis.fixture),false);
});
test('manual opening of an unready account routes to human; bulk activation stays in guarded automation',async()=>{
 const start=source.indexOf('  async activate({ nome, operator }) {')+'  async activate({ nome, operator }) {'.length;
 const end=source.indexOf('    return lockProfileAction(nome, async () => {',start);
 for(const [operator,human]of [['ui',true],['admin',true],['unknown',true],['bulk_open_all',false],['stock_provision:batch',false]]){
  let calls=0;
  const fn=vm.runInNewContext('(async function({nome,operator}){'+source.slice(start,end)+';return {ok:false,error:"account_configure_pending"};})',{
   __deltaAwaitHostBootReady:async()=>({ready:true}),isAccountProvisioningPending:()=>true,handlers:{invoke_human:async p=>{assert.equal(p.manualRequested,false);calls++;return {ok:true}}}
  });
  const r=await fn({nome:'fixture',operator});assert.equal(calls,human?1:0);assert.equal(r.ok,human);
 }
});
