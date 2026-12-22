'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const batch=require('./proxyOpenBatch'),policy=require('./independentOpening');
const {ProxyOpeningCoordinator}=require('./virtusProxyOpenQueue');
test('persisted Virtus rest supplies its reopen deadline without volatile Robe metadata',()=>{
 const want={active:true,virtus:'on'},schedule={phase:'rest',lastCheckAt:100,nextOpenAt:900};
 assert.equal(policy.nextReopenAt({online:false,want,schedule},200),900);
 assert.equal(policy.nextReopenAt({online:false,want,schedule,fallback:950},200),900);
 assert.equal(policy.nextReopenAt({online:true,want,schedule,fallback:950},200),null);
 for(const w of [{active:false,virtus:'on'},{active:true,virtus:'off'},{...want,humanHold:true}])assert.equal(policy.nextReopenAt({online:false,want:w,schedule},200),null);
 assert.equal(policy.nextReopenAt({online:false,want,schedule,restricted:true},200),null);
});
function fixture(){
 return {_openAll:{active:true,startedAt:100,mode:'direct_independent',independent:true,queue:['busy','ready','rest']},
  perfis:Object.fromEntries(['busy','ready','rest'].map(n=>[n,{active:true,virtus:'on'}]))};
}
test('busy profile never holds its peers and never counts as ready',async()=>{
 const d=fixture();
 const retry=policy.conflict(null,'account_profile_in_use',101);
 assert.equal(batch.blocks(d,'ready'),false);
 const evidence={ready:{online:true},busy:{retry},rest:{schedule:{phase:'rest',lastCheckAt:80,nextOpenAt:250}}};
 await batch.reconcile({snapshot:d,observe:async n=>policy.observe(evidence[n],120),update:async fn=>fn(d),now:()=>120});
 assert.equal(d._openAll.active,false);
 assert.deepEqual(d._openAll.summary,{ready:1,deferred:1,blocked:0,scheduled:1});
 assert.equal(d._openAll.progress.busy.reason,'account_profile_in_use');
 assert.equal(d._openAll.progress.rest.state,'scheduled');
 assert.equal(d.perfis.busy.active,true);
 assert.equal(policy.observe({online:false},120).state,'waiting');
});
test('proxy bootstrap holds only own unverified account in independent mode',()=>{
 const d=fixture();d._openAll.mode='proxy_bootstrap';d._openAll.progress={ready:{state:'ready'}};
 assert.equal(batch.blocks(d),false);assert.equal(batch.blocks(d,'ready'),false);
 assert.equal(batch.blocks(d,'busy'),true);assert.equal(batch.blocks(d,'other'),false);
 delete d._openAll.independent;assert.equal(batch.blocks(d,'ready'),true);
});
test('legacy migration requires a matching open request, preserves human, terminal and provisioning holds',()=>{
 const d=fixture();Object.assign(d._openAll,{mode:'mapped',lockOwner:'open_all_map:100'});delete d._openAll.independent;
 d.perfis.ready.virtus='off';d.perfis.busy.humanHold=true;d.perfis.busy.virtus='off';d.perfis.rest.provisioningPending=true;d.perfis.rest.virtus='off';
 d.perfis.other={active:true,virtus:'off'};
 for(const change of [{_cellsStopped:true},{_encerrarGen:1}]){
  const copy=structuredClone(d);Object.assign(copy,change);assert.equal(policy.upgrade(copy,'open_all_map:100',0),false);
 }
 assert.equal(policy.upgrade(d,'open_all_map:other',0),false);
 assert.equal(policy.upgrade(d,'open_all_map:100',0),true);
 assert.equal(d.perfis.ready.virtus,'on');for(const n of ['other','busy','rest'])assert.equal(d.perfis[n].virtus,'off');
 assert.equal(policy.upgrade(d,'open_all_map:100',0),false);
});
test('backoff is per account, bounded and resets after successful launch',()=>{
 let prior=null,now=100;
 for(const sec of [30,60,120,180,180]){
  prior=policy.conflict(prior,'account_profile_in_use',now);
  assert.equal(prior.nextAt-now,sec*1000);now=prior.nextAt;
 }
 assert.equal(policy.conflict(prior,'supervisor_denied:cooldown',now),prior);
 assert.equal(policy.conflict(prior,null,now),null);
 assert.equal(policy.conflict(null,'captcha_checkpoint',now),null);
});
test('a slow start cannot block an independent start or launch two copies of a profile',async()=>{
 const c=new ProxyOpeningCoordinator({limit:2});let finish,other=false;
 c.start('a',()=>new Promise(resolve=>finish=resolve));assert.equal(c.start('a',async()=>{}),false);
 assert.equal(c.start('b',async()=>{other=true;return {ok:true}}),true);
 await new Promise(setImmediate);assert.ok(other);assert.ok(c.running.has('a'));
 finish({ok:true});await c.settled();assert.equal(c.running.size,0);
});
test('stage counts partition open and closed profiles, without equating a visit with a sent reply',()=>{
 const p=[{active:true,trabalhando:true,virtusOnline:true},{active:true,robeEmExecucao:true,workStatus:'inbox_not_verified'},
 {active:true,workStatus:'automation_stopped',openingNow:true},{active:true,workStatus:'automation_stopped'},
 {active:false,workStatus:'virtus_rest_scheduled',virtusSchedule:{lastCheckAt:100,nextOpenAt:350}},{active:false,profileRetry:{nextAt:300}},
 {active:false,workStatus:'browser_closed'},{active:true,trabalhando:true,virtusOnline:true,robeEmExecucao:true},
 {active:true,workStatus:'account_restriction'},{active:false,openingNow:true}];
 const s=policy.summary(p,200);
 assert.deepEqual(s,{virtus:1,robe:1,both:1,starting:1,stopped:1,otherActive:1,rest:1,retry:1,opening:1,otherClosed:1});
});

test('real worker dispatch isolates an occupied folder, permits its retry and respects close or human hold',async()=>{
 const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
 const src=fs.readFileSync(path.join(__dirname,'worker.js'),'utf8');
 const begin=src.indexOf('        const proxyOpenMode=proxyOpeningEnabled();',src.indexOf('async function nurseTick()'));
 const end=src.indexOf('        coordinator.start(nome,openAccount);',begin);
 assert.ok(begin>0&&end>begin);
 const chunk=src.slice(begin,end)+'        coordinator.start(nome,openAccount);';
 const desired=fixture(),robeMeta={},calls=[],events=[],c=new ProxyOpeningCoordinator({limit:2,cooldownMs:0});
 const ctx={desired,robeMeta,NURSE_RAM_BACKOFF_MS:60000,controllers:new Map(),readDesiredForNurse:()=>desired,
   isLiveBrowserCtrl:()=>false,readAccountFlags:async()=>({}),require,openingPolicy:policy,
   accountHost:{workPending:()=>false},directOpeningCoordinator:c,proxyOpeningEnabled:()=>false,
   logger:{info(){}},reportAction:async()=>{},appealReadyPick:'',provisionLockSnap:null,
   provisionAudit:{append:x=>events.push(x)},activateOnce:async n=>{
    calls.push(n);if(n==='busy'&&calls.filter(x=>x===n).length===1)throw Error('account_profile_in_use');
    return {ok:true};
   }};
 const run=vm.runInNewContext('(async names=>{for(const nome of names){'+chunk+'}})',ctx);
 await run(['busy','ready']);await c.settled();
 assert.deepEqual(calls,['busy','ready']);assert.ok(robeMeta.busy.profileRetry.nextAt>Date.now());
 assert.equal(robeMeta.ready.profileRetry,null);assert.ok(events.some(x=>x.event==='profile_open_retry'));
 desired.perfis.ready.humanHold=true;await run(['ready']);await c.settled();
 desired._cellsStopped=true;await run(['busy']);await c.settled();assert.equal(calls.length,2);
 desired._cellsStopped=false;robeMeta.busy.profileRetry.nextAt=0;await run(['busy']);await c.settled();
 assert.equal(robeMeta.busy.profileRetry,null);assert.ok(events.some(x=>x.event==='profile_open_recovered'));
});
test('independent batch progress never blocks operator close or a newer batch',async()=>{
 const d=fixture(),replacement=fixture();replacement._openAll.startedAt++;
 await batch.reconcile({snapshot:d,observe:async()=>({state:'ready'}),update:async fn=>fn(replacement)});
 assert.equal(replacement._openAll.active,true);assert.equal(replacement._openAll.progress,undefined);
});

test('repeated Chrome launch failures wait per profile and expose only a bounded reason',()=>{
  const first=policy.conflict(null,'Browser não iniciou após 3 tentativas. Veja logs acima e o arquivo chrome_launch.log do perfil.',1000);
  assert.equal(first.reason,'chrome_launch_failed');
  assert.equal(first.nextAt,31000);
  const second=policy.conflict(first,'chrome_launch_failed:profile_busy',31000);
  assert.equal(second.nextAt,91000);
  assert.equal(policy.conflict(second,null,99000),null);
  assert.equal(policy.launchReason(Error('The browser is already running for C:/sensitive')), 'profile_busy');
  assert.equal(policy.launchReason(Error('spawn chrome.exe EACCES')),'access_denied');
  assert.equal(policy.launchReason(Error('Timed out after 30000 ms while waiting for the WS endpoint')), 'timeout');
  assert.equal(policy.launchReason(Error('Failed to launch the browser process! Code: 19\n private')), 'exit_19');
  assert.equal(policy.launchReason(Error('unknown private text')), 'unclassified');
});
