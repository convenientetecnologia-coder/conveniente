'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const source=fs.readFileSync(require.resolve('./virtusDelta'),'utf8');
function runtime(){
 const a=source.indexOf('function createSerialQueue(opts)'),b=source.indexOf('\nasync function loadCookies(',a);
 const factory=vm.runInNewContext('('+source.slice(a,b)+')',{Date,Promise,Error});
 const x=source.indexOf("  const enqueue=(fn,intent='observe',options={})=>"),y=source.indexOf('\n',x);
 const browser={__ctUnifiedDirect:{ui:require('./accountDirectUi').create()}};
 const wrap=vm.runInNewContext('(serialQueue,proxySession)=>{'+source.slice(x,y)+';return enqueue}',{browser});
 return {gate:browser.__ctUnifiedDirect.ui,queue:factory(),wrap};
}
test('real Virtus FIFO drains three ready CT replies between confirmed Robe items, never concurrent DOM',async()=>{
 const r=runtime(),enqueue=r.wrap(r.queue,null),release=await r.gate.acquireWork();let active=0,max=0,sends=0;
 const observe=await enqueue(()=>assert.fail('observation cannot navigate a form'));assert.equal(observe.skipped,true);
 const jobs=[0,1,2].map(()=>enqueue(async()=>{active++;max=Math.max(max,active);await new Promise(setImmediate);sends++;active--;return {ok:true};},'reply'));
 await new Promise(setImmediate);assert.equal(sends,0);
 await r.gate.checkpoint();await release();
 for(const result of await Promise.all(jobs))assert.equal(result.ok,true);
 assert.equal(sends,3);assert.equal(max,1);assert.equal(r.gate.workActive(),false);assert.equal(r.queue.getDepth(),0);
});
test('real scheduler keeps an empty account open and persists a 40-minute rest before a scheduled Robe batch',async()=>{
 const {EventEmitter}=require('node:events'),{create}=require('./virtusDirectScheduler'),M=60000;
 let now=Date.parse('2026-12-21T09:00:00-03:00'),closed=false;const started=now,saved=new Map(),browser=new EventEmitter();browser.isConnected=()=>!closed;
 const cfg={enabled:true};const api=create({clock:()=>now,random:()=>1,sessionConfig:()=>cfg,readState:n=>saved.get(n),saveState:(n,s)=>saved.set(n,s),setTimer:()=>({unref(){}}),clearTimer(){}});
 const postedAt=started+M,robeAt=postedAt+220*M;
 const session=api.attach({nome:'account',browser,probe:async()=>({ready:true,pending:false}),postingSchedule:()=>({postedAt,robeAt}),close:async()=>{closed=true;now+=M;browser.emit('disconnected');}});
 await session.tick();now+=M;await session.tick();assert.equal(closed,false);
 now=robeAt-40*M;await session.tick();assert.equal(closed,true);
 assert.equal(saved.get('account').phase,'rest');assert.equal(saved.get('account').nextOpenAt,robeAt);
 const restarted=create({clock:()=>now,random:()=>1,sessionConfig:()=>cfg,readState:n=>saved.get(n),saveState:(n,s)=>saved.set(n,s)});
 assert.equal(restarted.mayOpen('account'),false);assert.equal(restarted.snapshot('account').nextOpenAt,robeAt);
 now=robeAt;assert.equal(restarted.mayOpen('account'),true);
});
test('status of a closed legacy checking profile never fabricates an opening or a session deadline',()=>{
 const {Policy}=require('./virtusSchedulePolicy');
 const p=new Policy({clock:()=>100000,sessionConfig:()=>({enabled:true}),state:{version:1,phase:'checking',lastCheckAt:50000}});
 const before=p.snapshot();assert.equal(before.sessionOpenedAt,undefined);assert.equal(before.sessionUntil,undefined);
 p.serialize();assert.equal(p.snapshot().sessionOpenedAt,undefined);
 p.opened();assert.equal(p.snapshot().sessionOpenedAt,100000);
});
test('actual shared-page admission cannot race the initial Virtus boot navigation',async()=>{
 const worker=fs.readFileSync(require.resolve('./worker'),'utf8'),a=worker.indexOf('async function guardDirectWork('),b=worker.indexOf('\nasync function prepareDirectPublication',a);
 let resolveBoot,resolveForced,settled=false;const browser={__ctUnifiedDirect:{},isConnected:()=>true},ctrl={browser,virtus:new Promise(r=>{resolveBoot=r;}),deltaForcedVirtus:new Promise(r=>{resolveForced=r;})};
 const run=vm.runInNewContext(worker.slice(a,b)+';guardDirectWork',{directAccount:()=>true,controllers:new Map([['account',ctrl]]),Date,Promise,setTimeout,clearTimeout,require:n=>require(n)});
 const job=run('account',ctrl,'publish').then(value=>{settled=true;return value;});
 await new Promise(setImmediate);assert.equal(settled,false,'Robe must not navigate while initial Messenger boot still owns the page');
 resolveBoot({enqueueDeltaReply(){}});await new Promise(setImmediate);assert.equal(settled,false,'forced boot also must finish before Robe');
 resolveForced({enqueueDeltaReply(){}});assert.equal((await job).ok,true);
});
test('a hung boot returns its local deadline instead of holding the server posting queue forever',async()=>{
 const {waitForRuntime}=require('./accountDirectSession');
 assert.equal(await waitForRuntime(new Promise(()=>{}),{timeoutMs:5}),null);
 assert.equal(await waitForRuntime(Promise.reject(Error('boot failed')),{timeoutMs:5}),null);
 const runner={};assert.equal(await waitForRuntime(Promise.resolve(runner),{timeoutMs:5}),runner);
});
