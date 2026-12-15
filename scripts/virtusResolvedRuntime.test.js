'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(require.resolve('./worker'),'utf8');
const code=source.slice(source.indexOf('function __deltaProxyRuntimeHealth('),source.indexOf('function __deltaHandleCityCollectSettled('))+';({resolve:__deltaResolveVirtusRunner,health:__deltaProxyRuntimeHealth})';
function fixture({running=true,inbox=true,human=false,cadastro=false,proxy=true,bootReady=true}={}){
 let starts=0,stops=0;
 const holds={human,cadastro,handoff:false};
 const state={observer:{registered:true,guard:{running,epochOk:true}},lastInbox:{ok:inbox}};
 const runner={enqueueDeltaReply(){},enqueueDeltaGreetingFlow(){}};
 const ctrl={browser:{isConnected:()=>true,...(proxy?{__ctVirtusProxy:{snapshot:()=>state}}:{})},virtus:Promise.resolve(runner),trabalhando:false};
 const controllers=new Map([['account',ctrl]]);
 const api=vm.runInNewContext(code,{controllers,accountHost:{workPending:()=>holds.handoff},isAccountProvisioningPending:()=>holds.cadastro,isProfileHumanHeld:()=>holds.human,isRobeBusy:()=>false,isOxyFaxinaHold:()=>false,__deltaAttachCityCollectSettledHandler(){},proxyHealthCheckFor:()=>async()=>({ok:true}),logger:{info(){}},process:{env:{}},_stopVirtusRunnerMaybePromise:async()=>{stops++;return true},deltaVirtus:{startVirtusDeltaRuntime:async()=>{starts++;state.observer.guard.running=bootReady;state.lastInbox.ok=bootReady;return runner}},String,Number,Promise});
 return {api,ctrl,state,runner,holds,starts:()=>starts,stops:()=>stops};
}
test('a verified running proxy runtime restores the real working state without another startup',async()=>{
 const f=fixture();assert.equal(await f.api.resolve('account',{need:'reply'}),f.runner);assert.equal(f.ctrl.trabalhando,true);assert.equal(f.starts(),0);
});
test('a stopped runner is not reused as active hands; a fresh verified startup restores it',async()=>{
 const f=fixture({running:false});assert.equal(await f.api.resolve('account',{need:'reply'}),f.runner);assert.equal(f.starts(),1);assert.equal(f.stops(),1);assert.equal(f.ctrl.trabalhando,true);
});
test('runtime objects, unverified inboxes and old epochs never manufacture a verified working proof',async()=>{
 const f=fixture({inbox:false});assert.equal(await f.api.resolve('account',{need:'reply'}),f.runner);assert.equal(f.ctrl.trabalhando,false);
 f.state.observer.guard.epochOk=false;assert.equal(f.api.health(f.ctrl).usable,false);
 f.state.observer.guard.epochOk=true;f.state.observer.registered=false;assert.equal(f.api.health(f.ctrl).usable,false);
 const legacy=fixture({proxy:false});await legacy.api.resolve('account',{need:'reply'});assert.equal(legacy.ctrl.trabalhando,false);
});
test('human and cadastro holds prevent runtime recovery and working-state changes',async()=>{
 for(const options of [{human:true},{cadastro:true}]){const f=fixture(options);assert.equal(await f.api.resolve('account',{need:'reply'}),null);assert.equal(f.ctrl.trabalhando,false);assert.equal(f.starts(),0);}
});
test('a hold arriving while the existing runtime resolves is rechecked before returning hands',async()=>{
 for(const hold of ['human','cadastro','handoff']){const f=fixture();let finish;f.ctrl.virtus=new Promise(r=>finish=r);const task=f.api.resolve('account',{need:'reply'});f.holds[hold]=true;finish(f.runner);assert.equal(await task,null);assert.equal(f.ctrl.trabalhando,false);}
});
test('an unusable initialized runner is stopped and cleared instead of leaving an orphan',async()=>{
 const f=fixture({running:false,bootReady:false});assert.equal(await f.api.resolve('account',{need:'reply'}),null);assert.equal(f.stops(),2);assert.equal(f.ctrl.virtus,null);assert.equal(f.ctrl.trabalhando,false);
});
