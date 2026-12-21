'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(require.resolve('./worker'),'utf8');
function fixture(){
 const start=source.indexOf('function directVirtusPendingWork('),end=source.indexOf('\nfunction directRouteIdle(',start);
 assert(start>=0&&end>start,'real shared pending-work guard must be installed');
 const state={cadence:false,outbox:false},waiting=new Map(),threads=new Map(),ingress=new Map();
 const run=vm.runInNewContext(source.slice(start,end)+';directVirtusPendingWork',{
  require:key=>key==='./virtusReplyCadence'?{hasPending:()=>state.cadence}:{hasPending:()=>state.outbox},
  controllers:new Map(),__deltaWaitingReadQueue:waiting,__deltaThreadStateMap:threads,__deltaReplyIngressIdsByAccount:ingress,admitDeltaReply:{pending:()=>false}
 });
 return{run,state,waiting,threads,ingress};
}
test('cadence, durable outbox, waiting DOM reads and capture buffers independently block optional routes',()=>{
 const f=fixture();assert.equal(f.run('a',{},{}),false);
 for(const flag of ['cadence','outbox']){f.state[flag]=true;assert.equal(f.run('a',{},{}),true);f.state[flag]=false;}
 f.waiting.set('a',{threads:['thread']});assert.equal(f.run('a',{},{}),true);f.waiting.clear();
 f.threads.set('one',{nome:'a',status:'new_buffering',messages:[{}]});assert.equal(f.run('a',{},{}),true);f.threads.clear();
 f.ingress.set('a',new Set(['reply']));assert.equal(f.run('a',{},{}),true);f.ingress.clear();assert.equal(f.run('a',{},{}),false);
});
test('historical rows and pending work from another account do not block a healthy account',()=>{
 const f=fixture();f.threads.set('old',{nome:'a',status:'processed_historical',messages:[{}],timerDueAt:100});
 f.waiting.set('b',{running:true,threads:['thread']});assert.equal(f.run('a',{},{}),false);
});
test('all real optional phases share the same admission and cancellation guard',()=>{
 const idle=source.slice(source.indexOf('function directRouteIdle('),source.indexOf('async function queueDirectVirtusRoute('));
 const run=source.slice(source.indexOf('async function runDirectVirtusNavigation('),source.indexOf('const directTaskWakes'));
 assert.match(idle,/directVirtusPendingWork\(nome,\s*browser,\s*runner\)/);
 assert.match(run,/directVirtusPendingWork\(nome,\s*browser/);
 assert.match(run,/setInterval\(/);assert.match(run,/pending\(\)/);
});

test('pending outbox cancels entry, mid, maintenance and exit and releases every semaphore slot',async()=>{
 const a=source.indexOf('async function runDirectVirtusNavigation('),b=source.indexOf('\nconst directTaskWakes',a);
 assert(b>a);
 for(const phase of ['entry','mid','maintenance','exit']){
  let pending=false,poll;const navigations=[],page={url:()=> 'https://www.facebook.com/',isClosed:()=>false,goto:async(_u,opts)=>navigations.push(opts.timeout),_client:()=>({send:async()=>{}})};
  const browser={isConnected:()=>true},ctrl={browser,mainPage:page};
  const context={manifestStore:{read:async()=>({})},require:()=>({until:()=>0}),controllers:new Map([['a',ctrl]]),directVirtusPendingWork:()=>pending,
   _shuttingDown:false,isRobeBusy:()=>false,accountHost:{workPending:()=>false},admitDeltaReply:{pending:()=>false},__deltaReplyIngressIdsByAccount:new Map(),
   directRouteActiveCount:0,MAX_CONCURRENT_DIRECT_ROUTES:2,ROUTE_BUDGET_MS:480000,AbortController,URL,Date,Promise,
   setTimeout,clearTimeout,setInterval:fn=>(poll=fn,{unref(){}}),clearInterval(){},recordDirectRouteOutcome(){},provisionAudit:{append(){}}};
  const run=vm.runInNewContext(source.slice(a,b)+';({run:runDirectVirtusNavigation,count:()=>directRouteActiveCount})',context);
  const result=await run.run('a',browser,page,phase,()=>{pending=true;poll();return new Promise(()=>{})});
  assert.equal(result.reason,'virtus_navigation_priority');assert.equal(run.count(),0);assert.equal(browser.__ctVirtusNavigation,undefined);
  assert.deepEqual(navigations,phase==='exit'?[]:[3500]);
 }
});
