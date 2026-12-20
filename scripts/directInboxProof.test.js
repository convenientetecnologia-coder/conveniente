'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {create}=require('./virtusDirectScheduler');
const {directPage,restoreDirect,readDirect}=require('./virtusInboxRoute');
const inbox='https://www.facebook.com/messages/';
const home='https://www.facebook.com/';
test('only a dedicated Facebook landing can be returned to Messenger',async()=>{
 for(const u of [home,home+'marketplace/',home+'index.php'])assert.equal(directPage(u),'landing');
 for(const u of [inbox,inbox+'t/123','https://www.messenger.com/t/42'])assert.equal(directPage(u),'inbox');
 for(const u of ['https://evil.test/?facebook.com/messages/',home+'checkpoint/',home+'marketplace/create/item','https://m.facebook.com.evil.test/','https://foo.facebook.com/','http://www.facebook.com/','https://www.messenger.com/login','about:blank']){
  assert.equal(directPage(u),'other',u);
  const result=await restoreDirect({page:{url:()=>u},allowed:()=>true,healthCheck:async()=>assert.fail('unrelated page')});
  assert.equal(result.ok,false);
 }
});
test('return requires a fresh health check and actual inbox URL after navigation',async()=>{
 for (const mode of ['held','changed','blocked','wrong','ok']) {
  let at=home,active=true,calls=0;
  const page={url:()=>at,goto:async url=>{calls++;at=mode==='wrong'?home+'login/':url;}};
  const result=await restoreDirect({page,allowed:()=>active,healthCheck:async()=>{
    if(mode==='held')active=false;
    if(mode==='changed')at=home+'checkpoint/';
    return {ok:mode!=='blocked'};
  }});
  assert.equal(calls,['ok','wrong'].includes(mode)?1:0,mode);
  assert.equal(result.ok,mode==='ok',mode);
 }
});
test('empty stale snapshot never wins against new unread or unknown grid',async()=>{
 const page={url:()=>inbox};
 for(const known of [true,false]){
  const r=await readDirect({page,prepare:async()=>({ok:true,readiness:{ready:true,empty:true}}),pending:async()=>({known,pending:true})});
  assert.equal(r.ready,known);assert.equal(r.pending,true);
 }
 const r=await readDirect({page,prepare:async()=>({ok:true,readiness:{ready:true}}),pending:async()=>{page.url=()=>home;return {known:true,pending:false}}});
 assert.equal(r.ready,false);assert.equal(r.needsRoute,true);
});
function session(mode){
 let time=1e6,closed=0,repairs=0,reads=0;
 const b=new EventEmitter(),events=[];b.isConnected=()=>true;
 const api=create({clock:()=>time,readState:()=>({}),saveState(){},setTimer:()=>({}),clearTimer(){},onEvent:r=>events.push(r),random:()=>0});
 const visit=api.attach({nome:'test',browser:b,probe:async()=>{
  reads++;
  if(reads===1||mode==='lost'||mode==='fail')return {ready:false,needsRoute:true,reason:'messages_route_lost'};
  return {ready:true,pending:false};
 },navigate:async guard=>{
  repairs++;
  assert.equal(guard(),true);
  if(mode==='incoming')api.incoming('test',time,'new','1');
  if(mode==='closed')visit.stop();
  if(mode==='incoming'||mode==='closed')assert.equal(guard(),false);
  return {ok:mode!=='fail'};
 },close:async()=>{closed++}});
 return {tick:async()=>{await visit.tick();time+=16000},state:()=>({closed,repairs,reads}),events};
}
test('a recovered URL never counts as an inbox visit without two fresh checks',async()=>{
 const s=session('ok');await s.tick();await s.tick();assert.equal(s.state().closed,0);
 await s.tick();await s.tick();assert.deepEqual(s.state(),{repairs:1,reads:3,closed:1});
 assert.equal(s.events.filter(x=>x.event==='direct_virtus_rest'&&x.routeRecovered===true).length,1);
});
test('lost, detached, inbound and failed recovery cannot produce a cold rest or immediate retry loop',async()=>{
 for(const mode of ['lost','closed','incoming','fail']){
  const s=session(mode);await s.tick();await s.tick();await s.tick();
  assert.equal(s.state().closed,0,mode);assert.equal(s.state().repairs,1,mode);
  assert.equal(s.events.some(x=>x.event==='direct_virtus_rest'),false);
 }
});

test('worker recovery owns one FIFO slot and yields to an inbound queued while checking',async()=>{
 const fs=require('node:fs'),vm=require('node:vm');
 const source=fs.readFileSync(require.resolve('./worker'),'utf8');
 const queueSource=fs.readFileSync(require.resolve('./virtusDelta'),'utf8');
 const q=vm.runInNewContext('('+queueSource.slice(queueSource.indexOf('function createSerialQueue(opts)'),queueSource.indexOf('\nasync function loadCookies('))+')',{setTimeout,clearTimeout})();
 let opt,at=inbox,times=0,competing=false,other;
 const page={url:()=>at,goto:async u=>{times++;at=u},isClosed:()=>false};
 const browser={__ctNetworkPurpose:'virtus',pages:async()=>[page]},ctrl={browser,trabalhando:true};
 const runner={page,enqueueScheduleCheck:fn=>q(fn,'observe',{propagateError:true}),getQueueDepth:()=>q.getDepth(),getSweepBusy:()=>({busy:q.isRunning()}),stop:async()=>{}};
 const route={...require('./virtusInboxRoute'),restoreDirect:opts=>restoreDirect({...opts,healthCheck:async()=>{
  assert.equal(q.getDepth(),1);
  if(competing)other=q(async()=>42,'reply');
  return {ok:true};
 }})};
 const env={directScheduleEnabled:()=>true,directVirtusRoutePlan:()=>({mode:'runtime_only'}),controllers:new Map([['a',ctrl]]),directVirtusScheduler:{attach:o=>(opt=o,{stop(){}})},readJsonFile:()=>({perfis:{a:{active:true}}}),desiredPath:'test',isRobeBusy:()=>false,accountHost:{workPending:()=>false},require:k=>k==='./virtusInboxRoute'?route:require(k),Date};
 const install=vm.runInNewContext(source.slice(source.indexOf('async function installDirectVirtusSchedule('),source.indexOf('\nconst directRouteLastAt'))+';installDirectVirtusSchedule',env);
 await install('a',browser,runner);
 at=home;
 assert.equal((await opt.probe()).needsRoute,true);
 assert.equal((await opt.navigate(()=>true)).ok,true);assert.equal(times,1);
 at=home;competing=true;
 assert.equal((await opt.navigate(()=>true)).ok,false);await other;assert.equal(times,1);
 ctrl.humanControl=true;
 assert.equal((await opt.navigate(()=>true)).ok,false);assert.equal(times,1);
});
