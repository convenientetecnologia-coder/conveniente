'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),vm=require('node:vm');
const {create}=require('./fullRestart');
function fixture(fn){const root=fs.mkdtempSync(path.join(os.tmpdir(),'full-restart-'));return Promise.resolve().then(()=>fn(root)).finally(()=>fs.rmSync(root,{recursive:true,force:true}))}
test('full restart requires explicit confirmation and never launches on unsupported OS',()=>fixture(async root=>{
 let calls=0;const execute=async()=>{calls++;return '{}'};
 assert.equal((await create({root,pid:77,platform:'win32',execute}).schedule({})).error,'full_restart_confirmation_required');
 assert.equal((await create({root,pid:77,platform:'linux',execute}).schedule({confirm:true})).error,'full_restart_requires_windows');assert.equal(calls,0);
}));
test('launch is hidden, uses fixed script and verified parent PID, reports scheduling rather than completion, and prevents duplicate helpers',()=>fixture(async root=>{
 let calls=0;const execute=async(exe,args)=>{calls++;assert.ok(exe.endsWith('powershell.exe'));assert.equal(args[args.indexOf('-WindowStyle')+1],'Hidden');assert.equal(args[args.indexOf('-IndexPid')+1],'77');assert.equal(args[args.indexOf('-File')+1],path.join(root,'scripts/fullRestart.ps1'));return JSON.stringify({ok:true,helperPid:88})};
 const manager=create({root,pid:77,platform:'win32',execute});const result=await manager.schedule({confirm:true});
 assert.equal(result.ok,true);assert.equal(result.accepted,true);assert.equal(result.status,'restart_scheduled');assert.equal(result.oldIndexPid,77);assert.equal(result.helperPid,88);assert.equal(result.completed,undefined);
 const again=await manager.schedule({confirm:true});assert.equal(again.error,'full_restart_pending');assert.equal(calls,1);
}));
test('launch failure leaves existing processes untouched and releases its pending request for a retry',()=>fixture(async root=>{
 let calls=0;const manager=create({root,pid:77,platform:'win32',execute:async()=>{calls++;if(calls===1)throw Error('WMI access denied');return JSON.stringify({ok:true,helperPid:88})}});
 assert.equal((await manager.schedule({confirm:true})).ok,false);assert.equal(fs.existsSync(path.join(root,'dados/restart_full_pending.json')),false);assert.equal((await manager.schedule({confirm:true})).ok,true);
}));
test('download must succeed before scheduling a full restart; worker-only updater is not used',async()=>{
 const source=fs.readFileSync(path.join(__dirname,'dashboard.js'),'utf8'),a=source.indexOf('async function execUpdateAndRestartFull('),b=source.indexOf('\nasync function execUpdateAndReload(',a);
 let fail=false;const order=[];const context=vm.createContext({execSelfUpdate:async cmd=>{order.push('download');assert.equal(cmd.payload.restart,false);if(fail)throw Error('git pull failed')},require:name=>{assert.equal(name,'./fullRestart');return {create:()=>({schedule:async()=>{order.push('schedule');return {ok:true,accepted:true}}})}}});
 vm.runInContext(source.slice(a,b),context);
 context.cmd={payload:{confirm:true,branch:'main'}};await vm.runInContext('execUpdateAndRestartFull(cmd)',context);assert.deepEqual(order,['download','schedule']);
 order.length=0;fail=true;await assert.rejects(vm.runInContext('execUpdateAndRestartFull(cmd)',context),/git pull failed/);assert.deepEqual(order,['download']);
 order.length=0;context.cmd={payload:{confirm:false}};assert.equal((await vm.runInContext('execUpdateAndRestartFull(cmd)',context)).ok,false);assert.deepEqual(order,[]);
});

test('a full update preserves scheduled night closure while retaining explicit reopen behavior elsewhere',async()=>{
 for(const state of [null,{enabled:true,changedBy:'bulk_open_all'},{enabled:false,changedBy:'manual_close'},{enabled:false,changedBy:'daily_window_scheduler'}])await fixture(async root=>{
  fs.mkdirSync(path.join(root,'dados'));if(state)fs.writeFileSync(path.join(root,'dados/desired.json'),JSON.stringify({_autoOpen:state}));
  const manager=create({root,pid:77,platform:'win32',execute:async()=>JSON.stringify({ok:true,helperPid:88})});assert.equal((await manager.schedule({confirm:true})).ok,true);
  const job=JSON.parse(fs.readFileSync(path.join(root,'dados/restart_full_pending.json')));assert.equal(job.reopenAfterRestart,state?.changedBy!=='daily_window_scheduler');
 });
});

test('unreadable desired intent cannot launch a restart that guesses whether to reopen',()=>fixture(async root=>{
 fs.mkdirSync(path.join(root,'dados'));fs.writeFileSync(path.join(root,'dados/desired.json'),'{');let calls=0;
 const result=await create({root,pid:77,platform:'win32',execute:async()=>{calls++;return '{}'}}).schedule({confirm:true});assert.equal(result.ok,false);assert.equal(calls,0);
}));

test('restart releases only its own temporary stop latch and cannot erase a separate operator stop',()=>fixture(async root=>{
 const requestId=require('node:crypto').randomUUID();fs.mkdirSync(path.join(root,'dados'));fs.writeFileSync(path.join(root,'dados/restart_full_pending.json'),JSON.stringify({requestId,requestedAt:1000,deadlineAt:10000}));
 let hold={active:true,reason:'stop_workers',by:'full_restart:'+requestId,at:1001},cleared=0,latch=0;
 const dependencies={root,clock:()=>2000,bootIntent:{readHumanHold:()=>hold,clearHumanHold:()=>cleared++},cellLifecycle:{setCellsStopped:value=>{assert.equal(value,false);latch++}}};
 assert.equal(require('./fullRestart').releaseOwnedRestartHold(requestId,dependencies).ok,true);assert.equal(cleared,1);assert.equal(latch,1);
 for(const bad of [{...hold,by:'api_cells_stop'},{...hold,at:999},{...hold,by:'full_restart:'+require('node:crypto').randomUUID()}]){hold=bad;assert.throws(()=>require('./fullRestart').releaseOwnedRestartHold(requestId,dependencies),/owner_mismatch/)}
 assert.equal(cleared,1);assert.equal(latch,1);
 assert.throws(()=>require('./fullRestart').releaseOwnedRestartHold(requestId,{...dependencies,clock:()=>10001}),/request_mismatch/);
}));

test('legacy stop migration is bound to one observed timestamp and refuses a later operator stop',()=>fixture(async root=>{
 const requestId=require('node:crypto').randomUUID();fs.mkdirSync(path.join(root,'dados'));fs.writeFileSync(path.join(root,'dados/restart_full_pending.json'),JSON.stringify({requestId,requestedAt:1000,deadlineAt:10000}));
 let at=1001,cleared=0;
 const dependencies={root,clock:()=>2000,legacyHoldAt:1001,bootIntent:{readHumanHold:()=>({active:true,reason:'stop_workers',by:'api_cells_stop',at}),clearHumanHold:()=>cleared++},cellLifecycle:{setCellsStopped(){}}};
 assert.equal(require('./fullRestart').releaseOwnedRestartHold(requestId,dependencies).ok,true);at=1002;
 assert.throws(()=>require('./fullRestart').releaseOwnedRestartHold(requestId,dependencies),/owner_mismatch/);assert.equal(cleared,1);
}));
