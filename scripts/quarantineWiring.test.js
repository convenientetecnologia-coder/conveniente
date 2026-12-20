'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(require.resolve('./worker'),'utf8').replace(/\r\n/g,'\n');
test('real worker rejects reopening and restarting during persisted quarantine',async()=>{
 const until=Date.now()+3600000;
 for(const [marker,name,args] of [
  ['async function activateOnce(nome,','activateOnce',['fixture']],
  ['async function start_work({ nome, operator })','start_work',[{nome:'fixture'}]]
 ]){
  const start=source.indexOf(marker),end=source.indexOf('  const boot = await __deltaAwaitHostBootReady();',start);
  assert(start>=0&&end>start);let checks=0;
  const run=vm.runInNewContext(source.slice(start,end)+"throw Error('past_gate');}\n"+name,{
   manifestStore:{read:async()=>({robeRateLimitedUntil:until})},
   require:id=>{assert.equal(id,'./accountRateLimitGuard');return require('./accountRateLimitGuard')},
   isAccountProvisioningPending:()=>{checks++;return false},Date,Error
  });
  const result=await run(...args);assert.equal(result.error,'account_rate_limited');
  assert.equal(result.retryAt,until);assert.equal(checks,0);
 }
});
test('planned quarantine stops Virtus and CDP without reconnecting or touching other accounts',async()=>{
 const start=source.indexOf('function attachBrowserLifecycle('),end=source.indexOf('function resolveChromeUserDataRoot(',start);
 const events=[];let callback;
 const browser={__ctPlannedLifecycleClose:'rate_limited_quarantine',once:(_,fn)=>callback=fn,__ctVirtusDirectSession:{stop:()=>events.push('schedule_stop')}};
 const ctrl={browser,virtus:{},trabalhando:true},other={browser:{}},controllers=new Map([['fixture',ctrl],['other',other]]);
 const attach=vm.runInNewContext(source.slice(start,end)+';attachBrowserLifecycle',{
  chromeHeapFaxina:{elevateMaxListeners(){}},logger:{info(){},warn(){}},controllers,
  _stopVirtusRunnerMaybePromise:async r=>{assert.equal(r,ctrl.virtus);events.push('runner_stop')},
  __deltaDetachCdpSession:async(name,options)=>{assert.equal(name,'fixture');assert.equal(options.expectedCtrl,ctrl);events.push('cdp_detach')},
  stopPruneLoop:name=>{assert.equal(name,'fixture');events.push('prune_stop')},
  tryReconnectAfterDisconnected:()=>{throw Error('must_not_reconnect')}
 });
 attach('fixture',browser);await callback();assert.deepEqual(events,['schedule_stop','runner_stop','cdp_detach','prune_stop']);
 assert.equal(ctrl.trabalhando,false);assert.equal(controllers.has('fixture'),false);assert.equal(controllers.get('other'),other);
});
test('dashboard reports account pause without claiming Virtus is still responding',()=>{
 const html=fs.readFileSync(require.resolve('../public/index.html'),'utf8'),start=html.indexOf('if (Number(p.robeRateLimitedUntil) > Date.now())'),pills=[];
 const snippet=html.slice(start,html.indexOf('if (p.robePostError',start));
 vm.runInNewContext(snippet,{p:{robeRateLimitedUntil:Date.now()+3600000},Date,Number,
  buildPill:(text,kind)=>({text,kind}),titleRow:{append:p=>pills.push(p)}});
 assert.equal(pills.length,1);assert.match(pills[0].text,/Conta:/);assert.match(pills[0].title,/Atividades da conta pausadas/);
});
