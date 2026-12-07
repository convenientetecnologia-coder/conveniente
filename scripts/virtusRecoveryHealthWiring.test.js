'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(require.resolve('./worker'),'utf8').replace(/\r\n/g,'\n');
function harness(){
 const observed={queues:[],writes:0,manifest:{accountFlags:{}},health:{ok:true,state:'ready'}};
 const context={require:name=>name==='./virtusOnlineHealth'?{check:async()=>{if(observed.error)throw observed.error;return observed.health}}:require(name),
  controllers:new Map(),manifestStore:{update:async(_nome,fn)=>{observed.writes++;observed.manifest=fn(observed.manifest)}},invalidateAccountFlagsCache(){},queueAutoLoginRemediate:(nome,options)=>observed.queues.push({nome,...options}),Date,setImmediate,enterHumanMode:async()=>{}};
 vm.createContext(context);
 const start=source.indexOf('function proxyHealthCheckFor('),end=source.indexOf('function startVirtusByEngine(',start);
 assert.ok(start>0&&end>start);vm.runInContext(source.slice(start,end),context);
 return {context,observed,check:browser=>context.proxyHealthCheckFor(browser,'account')};
}
test('both real runtime startup configurations retain login recovery checks',async()=>{
 const {context,observed}=harness(),browser={__ctVirtusProxy:{}},cfg={epoch:0};
 Object.assign(context,{browser,nome:'account',cfg,autoMode:{mode:'full'},process:{env:{}},__deltaPrepareBootInterlockEar(){},__deltaIsBootEarReady(){},shrinkRootPidAfterMessagesBoot(){}});
 const a=source.indexOf('  const baseCfg = {',source.indexOf('function startVirtusByEngine(')),b=source.indexOf("  if (eng === 'delta')",a);
 vm.runInContext(source.slice(a,b)+'this.normal=baseCfg;',context);
 let forced;
 Object.assign(context,{ctrl:{browser,virtusEpoch:0},deltaVirtus:{startVirtusDeltaRuntime:(_browser,_nome,c)=>{forced=c;return {}}},bypassInterlockForReply:false,bootInterlockEnabled:true,bootInterlockHoldMs:3000});
 const c=source.indexOf('    ctrl.virtus = deltaVirtus.startVirtusDeltaRuntime(ctrl.browser, nome, {'),d=source.indexOf('    const booted =',c);
 assert.ok(c>0&&d>c);vm.runInContext(source.slice(c,d),context);
 for(const config of [context.normal,forced]){
  assert.equal(typeof config.proxyHealthCheck,'function');observed.health={ok:false,state:'login',reason:'aymh_continue'};
  const result=await config.proxyHealthCheck({});assert.equal(result.state,'login');
 }
 assert.equal(observed.queues.length,2);assert.ok(observed.queues.every(q=>q.reason==='aymh_continue'&&q.immediate));
});
test('transport failures propagate without inventing an account or credential failure',async()=>{
 const {check,observed}=harness(),failure=Error('virtus_transport_unhealthy');observed.error=failure;
 await assert.rejects(check({__ctVirtusProxy:{}})({}),e=>e===failure);
 assert.equal(observed.writes,0);assert.equal(observed.queues.length,0);
});
test('observed CAPTCHA stays a restriction and never queues credential recovery',async()=>{
 const {check,observed}=harness();observed.health={ok:false,state:'captcha',reason:'captcha_present'};
 await check({__ctVirtusProxy:{}})({});assert.equal(observed.manifest.accountFlags.captchaCheckpoint,true);assert.equal(observed.queues.length,0);
});
test('a browser without proxy keeps the existing direct-mode path',()=>{
 const {check}=harness();assert.equal(check({}),null);
});
