'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(require.resolve('./worker'),'utf8');
const start=source.indexOf('async function tryReconnectAfterDisconnected('),end=source.indexOf('\nasync function ensureFrozenShutdown(',start);
assert.ok(start>0&&end>start);
function reconnect({proxy=false,marked=false,enabled=true}={}){
 const events=[],old={browser:{...(marked?{__ctVirtusProxy:{turn:{closed:true}}}:{})}},ctrls=new Map([['test',old]]);let connects=0;
 const next={isConnected:()=>true,pages:async()=>[{}],disconnect:async()=>{}};
 const context={_shuttingDown:false,newFlowId:()=> 'test-flow',CDP_RECONNECT_CFG:{enabled,attempts:1,delaysMs:[0]},proxyOpeningEnabled:()=>proxy,robeMeta:{test:{wsEndpoint:'ws://127.0.0.1/fixture'}},isPidAlive:()=>true,provisionAudit:{append:r=>events.push(r)},puppeteer:{connect:async()=>{connects++;return next}},controllers:ctrls,copyAccountBrowserRuntimeState(){},browserHelper:{bindAccountIdentity:async()=>{}},__deltaDetachCdpSession:async()=>{},attachBrowserLifecycle(){},wirePageObservers:async()=>{},stopPruneLoop(){},maybeStartPruneLoop(){},installAccountTabGuards(){},isProfileHumanHeld:()=>false,Date,sleep:async()=>{}};
 return {run:vm.runInNewContext('('+source.slice(start,end)+')',context),old,next,ctrls,events,connects:()=>connects};
}
test('a disconnected proxy browser is never adopted as an ordinary browser without its chair session',async()=>{
 for(const opts of [{marked:true},{proxy:true}]){
  const f=reconnect(opts),r=await f.run('test',f.old);
  assert.equal(r.ok,false);assert.equal(r.reason,'proxy_session_requires_reopen');assert.equal(f.connects(),0);assert.equal(f.ctrls.get('test'),f.old);
 }
});
test('direct browsers retain normal CDP reconnection and disabled reconnect remains disabled',async()=>{
 const f=reconnect(),r=await f.run('test',f.old);assert.equal(r.ok,true);assert.equal(f.connects(),1);assert.equal(f.ctrls.get('test').browser,f.next);
 const off=reconnect({enabled:false});assert.equal((await off.run('test',off.old)).reason,'disabled');assert.equal(off.connects(),0);
});
test('proxy transport recreation uses a short randomized reopen pause while ordinary recovery retains its configured delay',()=>{
 const a=source.indexOf('function getControlledReopenDelayMs('),b=source.indexOf('\nfunction shouldCloseAfterLoginRemediateSuccess(',a);assert.ok(a>0&&b>a);
 const make=(proxy,random)=>vm.runInNewContext('('+source.slice(a,b)+')',{process:{env:{}},proxyOpeningEnabled:()=>proxy,isOpenAllSessionActive:()=>false,ULTRA_RECOVERY:{},_envMs:(_name,fallback)=>fallback,Math:{...Math,random,min:Math.min,max:Math.max,floor:Math.floor}});
 for(const r of ['disconnected','nurse_zombie']){assert.equal(make(true,()=>0)(r),60000);assert.equal(make(true,()=>.999999)(r),179999);assert.equal(make(false,()=>0)(r),300000);}
 assert.equal(make(true,()=>0)('chrome_sick'),45000);
});
