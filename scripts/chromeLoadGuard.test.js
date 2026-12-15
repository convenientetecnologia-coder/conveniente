'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const host=require('./accountBrowserHost');
test('account Chrome does not benchmark the local model on direct or proxy startup',()=>{
 const source=fs.readFileSync(require.resolve('./browser'),'utf8');
 const a=source.indexOf('function buildAccountChromeLaunchArgs('),b=source.indexOf('function accountChromeLaunchConfig(',a);
 const env={CHROME_EXTRA_ARGS:'--optimization-guide-performance-class=0 --disable-features=OtherDisabled --enable-features=OtherEnabled,OptimizationGuideModelExecution --disable-gpu'};
 const build=vm.runInNewContext(source.slice(a,b)+';buildAccountChromeLaunchArgs',{browserLanguageVoice:()=>({}),process:{env}});
 for(const proxy of ['', '127.0.0.1:12345']){
  const args=Array.from(build(proxy,{directNetwork:!proxy}));
  assert.deepEqual(args.filter(x=>x.startsWith('--optimization-guide-performance-class')),['--optimization-guide-performance-class=8']);
  const flags=args.filter(x=>x.startsWith('--disable-features='));
  assert.equal(flags.length,1);
  for(const feature of ['OptimizationGuideModelExecution','OtherDisabled','MediaRouter'])assert(flags[0].split('=')[1].split(',').includes(feature));
  assert(args.includes('--enable-features=OtherEnabled'));
  assert(args.includes('--disable-gpu'));
 }
});
test('a planned close uses the owned child once and does not start broad process scans',async()=>{
 const code=fs.readFileSync(require.resolve('./worker'),'utf8');
 const start=code.indexOf('async function hardCloseController('),end=code.indexOf('\nasync function killStrayChromes',start);
 let closes=0,scans=0,kills=0;
 const child={pid:491},b={__ctProfileOwnership:{childFor:()=>child},process:()=>child,close:async()=>{closes++}},ctrl={browser:b};
 const audit=[];
 const close=vm.runInNewContext(code.slice(start,end)+';hardCloseController',{Date,require:()=>({releaseSession:async()=>{}}),newFlowId:()=>1,provisionAudit:{append:x=>audit.push(x)},getAvailableMB:()=>0,__deltaDetachCdpSession:async()=>{},robeMeta:{test:{rootPid:1234}},manifestStore:{read:async()=>({userDataDir:'fixture'})},isPidAlive:pid=>pid===1234||!closes,issues:{append:async()=>{}},browserHelper:{killChromeProfileProcesses:()=>{kills++},getChromeProfilePidsMeta:()=>{scans++;return {ok:true,pids:[]}}},killProcessTreeByRootPid:async()=>{kills++},BROWSER_CLOSE_TIMEOUT_MS:50,sleep:()=>new Promise(()=>{}),accountHost:{closeAndWait:async browser=>{assert(browser.__ctPlannedLifecycleClose);closes++;}}});
 const r=await close('test',ctrl,{reason:'close_all'});
 assert.equal(r.rootPid,491);assert.equal(r.ok,true);assert.equal(kills,0);assert.equal(scans,0);assert.equal(closes,1);
});
test('load pressure requires two hot samples, prevents more launches and recovers with hysteresis',()=>{
 const {create}=require('./chromeLoadGuard');const g=create({cores:4});
 g.read(100,0);g.read(200,5);assert(!g.busy());g.read(300,12);assert(g.busy());
 g.read(400,35);assert(g.busy());g.read(500,92);assert(!g.busy());
 assert.equal(g.snapshot().cpu,43);
});
test('process CPU is measured as deltas for the registered browser, with no URLs or credentials',async()=>{
 let time=100,detached=0,cpu=0,pid=55;
 const {create}=require('./chromeLoadGuard'),g=create({cores:4,now:()=>time});
 const b={process:()=>({pid:55}),isConnected:()=>true,target:()=>({createCDPSession:async()=>({send:async()=>({processInfo:[{id:pid,type:'browser',cpuTime:cpu},{id:56,type:'renderer',cpuTime:cpu*2,url:'private'}]}),detach:async()=>{detached++}})})};
 assert.equal(await g.sample(b),null);
 time+=10000;cpu=5;
 const r=await g.sample(b);assert.equal(r.cpu,37.5);assert.equal(r.root,55);assert.equal(r.top,56);assert(!JSON.stringify(r).includes('private'));
 time+=10000;pid=57;assert.equal(await g.sample(b),null);assert.equal(detached,3);
});
test('concurrent attempts to close the same native browser share one shutdown',async()=>{
 let closes=0;const b={close:async()=>{closes++},isConnected:()=>!closes,process:()=>null};
 await Promise.all([host.closeAndWait(b),host.closeAndWait(b)]);
 assert.equal(closes,1);
});
test('ongoing pressure postpones the next launch without stranding the queue',async t=>{
 const root=fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(),'pressure-'));
 let time=0;
 const spacer=require('./globalLaunchSpacer').create({file:root+'/test.db',clock:()=>time,wait:async ms=>{time+=ms},busy:()=>time<7000});
 t.after(()=>{spacer.close();fs.rmSync(root,{recursive:true,force:true})});
 await spacer.run('one',async()=>assert(time>=7000 && time<10000));
 await spacer.run('one',async()=>assert(time<10000));
});
test('cold checks back off after inconclusive reads and do not overlap',async()=>{
 let time=10000,probes=0,closed=0;
 const scheduler=require('./virtusDirectScheduler').create({clock:()=>time,readState:()=>({}),saveState(){},setTimer:()=>({}),clearTimer(){}});
 const b=new(require('node:events').EventEmitter)();b.isConnected=()=>true;
 const visit=scheduler.attach({nome:'cold',browser:b,probe:async()=>({ready:++probes>=3,pending:false}),close:async()=>{closed++}});
 await Promise.all([visit.tick(),visit.tick()]);assert.equal(probes,1);
 time+=10000;await visit.tick();assert.equal(probes,1);
 time+=5000;await visit.tick();assert.equal(probes,2);
 time+=29000;await visit.tick();assert.equal(probes,2);
 time+=1000;await visit.tick();assert.equal(probes,3);
 time+=10000;await visit.tick();assert.equal(probes,3);assert.equal(closed,0);
 time+=5000;await visit.tick();assert.equal(probes,4);assert.equal(closed,1);
});
