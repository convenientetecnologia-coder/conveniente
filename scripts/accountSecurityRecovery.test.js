'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');

test('recognized protection intro is security pending even with an old verified login',()=>{
 const flow=require('./loginFlowState');
 for(const reason of ['account_security_entry','account_security_unresolved','security_step_unconfirmed']){
  const out=flow.summarize({loginRequired:true,loginReason:reason,loginFlow:{stage:'verified',at:100}});
  assert.equal(out.key,'security_review');assert.doesNotMatch(out.label,/tentativa não concluída/);
  assert.equal(flow.summarize({banned:true,loginRequired:true,loginReason:reason}),null);
 }
});

test('the real worker reconciliation schedules an existing open checkpoint without waiting for its network response',async()=>{
 const recovery=require('./accountSecurityRecovery'),source=fs.readFileSync(require.resolve('./worker'),'utf8');
 const start=source.indexOf('async function reconcileHumanState('),end=source.indexOf('\nlet cadastroRetryBusy',start);
 let release,observed=false,invalidated=false;
 const page={url:()=> 'https://www.facebook.com/checkpoint/123/',isClosed:()=>false};
 const ctrl={browser:{isConnected:()=>true,pages:async()=>[page]},trabalhando:false};
 const controllers=new Map([['fixture',ctrl]]),robeMeta={};
 const context={Date,Promise,Error,String,Number,Array,Object,Math,controllers,robeMeta,_shuttingDown:false,
  desiredPath:'fixture',readJsonFile:()=>({perfis:{fixture:{active:true}}}),isRobeBusy:()=>false,accountHost:{workPending:()=>false},
  HUMAN_RECONCILE_CFG:{enabled:true,minIntervalMs:0,maxPagesScan:8},
  browserHelper:{detectAccountSuspended:async()=>({banned:false}),detectLoginRequired:async()=>({loginRequired:true,reason:'account_security_entry'})},
  provisionAudit:{append(){}},logger:{info(){}},invalidateAccountFlagsCache:()=>invalidated=true,
  snapshotStatusAndWrite:async()=>{},scheduleTerminalBrowserClose:()=>{},readAccountFlags:async()=>({}),
  require:id=>{assert.equal(id,'./accountSecurityRecovery');return {...recovery,start:options=>recovery.start({...options,check:async()=>{observed=true;await new Promise(r=>release=r);return {ok:false,state:'code'}}})}}};
 const reconcile=vm.runInNewContext(source.slice(start,end)+';reconcileHumanState',context);
 const result=await reconcile('fixture',ctrl);assert.equal(result.state,'security_recovery');
 assert.equal(observed,true);assert.ok(ctrl._accountSecurityRecovery);assert.equal(invalidated,false);
 release();await ctrl._accountSecurityRecovery;assert.equal(invalidated,true);
});

test('recovery is single-flight per page, asynchronous, and releases after failure',async()=>{
 const recovery=require('./accountSecurityRecovery');let release,calls=0,completed=0;
 const page={},options={page,nome:'fixture',canAct:()=>true,onResult:async()=>completed++,check:async()=>{calls++;await new Promise(r=>release=r);throw Error('fixture_error')}};
 const first=recovery.start(options);assert.equal(first.started,true);assert.equal(calls,0);
 const second=recovery.start(options);assert.equal(second.started,false);assert.equal(second.task,first.task);
 await Promise.resolve();assert.equal(calls,1);release();assert.equal((await first.task).error,'fixture_error');assert.equal(completed,0);
 const retry=recovery.start({...options,check:async()=>({ok:false,state:'code'})});assert.equal(retry.started,true);await retry.task;assert.equal(completed,1);
});

test('human takeover or a handoff cancels before any click or terminal persistence',async()=>{
 const recovery=require('./accountSecurityRecovery');let owned=true,clicks=0,saves=0,release;
 const job=recovery.start({page:{},nome:'fixture',canAct:()=>owned,onResult:async()=>saves++,check:async({assertHealthy})=>{
  await new Promise(r=>release=r);assertHealthy();clicks++;return {ok:false,state:'password'};
 }});
 await Promise.resolve();owned=false;release();const out=await job.task;
 assert.equal(out.cancelled,true);assert.equal(clicks,0);assert.equal(saves,0);
 const blocked=recovery.start({page:{},canAct:()=>false,check:async()=>{throw Error('must not run')}});assert.equal(blocked.started,false);
});

test('native aggregation and CT snapshot both count human control together with restrictions',()=>{
 const perfis=[{nome:'a',humanControl:true,loginRequired:true,loginReason:'account_security_entry'},
  {nome:'b',humanHold:true,accountCodePhone:true},{nome:'c',humanControl:true,humanHold:true,banned:true},
  {nome:'d',humanControl:false,loginRequired:true},{nome:'e',humanControl:'true'}];
 const native=require('./serverCardAgg').buildServerCardAggs({perfis});assert.equal(native.flagsAgg.human_invoked,3);
 if(!process.env.CT_SOURCE_ROOT)return;
 const source=fs.readFileSync(process.env.CT_SOURCE_ROOT+'/index.js','utf8'),start=source.indexOf('    const flagsAgg = (() => {'),end=source.indexOf('})();',start)+5;
 const flags=vm.runInNewContext(source.slice(start,end)+';flagsAgg',{preferSnapshotRecompute:true,pollFlagsAgg:{},s:{status:{perfis}},fbAccountState:{classify:()=>({kind:'login_other'})}});
 assert.equal(flags.human_invoked,3);
});
