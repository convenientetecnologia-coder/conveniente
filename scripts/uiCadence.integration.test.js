'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const src=fs.readFileSync(require.resolve('./robe'),'utf8');
function fn(name,context){const start=src.indexOf('async function '+name+'('),end=src.indexOf('\n}',start)+2;return vm.runInNewContext('('+src.slice(start,end)+')',context);}
test('a publish pacing budget failure happens before arming the journal or clicking Publish',async()=>{
 let armed=0,clicked=0;const run=fn('clickFlowExactRetry',{require:id=>{assert.equal(id,'./uiCadence');return {pause:async()=>{throw Error('ui_cadence_budget_insufficient')}}},
  dismissListingError:async()=>false,dismissOpenListbox:async()=>{},findFooterAction:async()=>({kind:'publicar',handle:{}}),
  stepLog:{appendJSONL(){}},sleep:async()=>{},clickOnce:async()=>clicked++,Math,Number});
 await assert.rejects(run({browser:()=>({})},'fixture',{onBeforePublish:async()=>null,onPublishClick:async()=>armed++}),/budget_insufficient/);
 assert.equal(armed,0);assert.equal(clicked,0);
});
test('composition never converts insufficient time into a zero-wait field action',async()=>{
 const waits=[],rows=[];const localRequire=require;
 const run=fn('waitBeforeComposeAction',{require:id=>id==='./robeComposeReady'?{ensure:async()=>({ready:true})}:id==='./uiCadence'?{wait:async(p,ms,options)=>waits.push({ms,reserve:options.reserveMs})}:localRequire(id),
  stepLog:{appendJSONL:(n,k,r)=>rows.push(r)},Math,Number,Date,Error,Object});
 const plan={enabled:true,slots:{before_price:7000}},page=left=>({browser:()=>({__ctIsolatedFlow:{deadlineAt:Date.now()+left}})});
 await assert.rejects(run(plan,'before_price',{page:page(92000)}),/budget_insufficient/);assert.equal(waits.length,0);
 await run(plan,'before_price',{page:page(110000)});assert.equal(waits[0].ms,7000);assert.equal(waits[0].reserve,90000);
 assert.ok(rows.some(r=>r.step==='compose_pacing_budget'));
});
test('the 40-second passive scheduler keeps inbound cancellation event-driven',()=>{
 let interval,cancel=0,cleared=0;const browser={isConnected:()=>true,once(){},off(){},__ctVirtusNavigation:{cancel:()=>cancel++}};
 const api=require('./virtusDirectScheduler').create({clock:()=>100000,readState:()=>({}),saveState(){},setTimer:(fn,ms)=>{interval=ms;return {unref(){}}},clearTimer:()=>cleared++});
 const runtime=api.attach({nome:'fixture',browser,probe:async()=>({ready:true,pending:false}),close:async()=>{}});
 assert.equal(interval,40000);api.incoming('fixture',100000,'thread','message');assert.equal(cancel,1);runtime.stop();assert.equal(cleared,1);
});
test('legacy renewal does not report top reached after exhausting its scroll budget',async()=>{
 const source=fs.readFileSync(require.resolve('./marketplaceRenewListings'),'utf8');const start=source.indexOf('async function scrollToTop('),end=source.indexOf('\n}',start)+2;let now=0;
 const run=vm.runInNewContext('('+source.slice(start,end)+')',{now:()=>now,safeEvaluate:async()=>null,
  require: id=>id==='./interactionBudget'?{timeout:(_p,ms)=>ms}:{wait:async(_p,ms,options)=>{now+=ms;assert.ok(now<=options.deadlineAt)}},Number});
 const out=await run({});assert.equal(out.ok,false);assert.equal(out.reason,'scroll_top_budget');assert.ok(now<=20000);
});

test('legacy scroll continues past the old cap and stops within the eight-minute wall-clock budget',async()=>{
 const source=fs.readFileSync(require.resolve('./marketplaceRenewListings'),'utf8');
 const start=source.indexOf('async function scrollToAgeThreshold('),end=source.indexOf('\n}',start)+2;let now=0,scrolls=0;
 const run=vm.runInNewContext('('+source.slice(start,end)+')',{
  now:()=>now,Date,Math,Number,SCROLL_STOP_AGE_DAYS:46,SCROLL_TOTAL_BUDGET_MS:Number(source.match(/const SCROLL_TOTAL_BUDGET_MS = ([\d_]+)/)[1].replaceAll('_','')),SCROLL_INTERVAL_MS:7200,SCROLL_STUCK_TICKS_LIMIT:180,SCROLL_STEP_PX:380,
  progress:async()=>{},safeEvaluate:async()=>{scrolls++;return {moved:true,top:scrolls*380,ageHit:false}},
  require:id=>id==='./interactionBudget'?{timeout:(_p,ms)=>ms}:{wait:async(_p,ms,options)=>{
   assert.equal(options.deadlineAt,480000);
   if(now+ms>options.deadlineAt)throw Error('ui_cadence_budget_insufficient');now+=ms;
  }}
 });
 await assert.rejects(run({}),/ui_cadence_budget_insufficient/);assert.ok(now>198000&&now<=480000);assert.ok(scrolls<70);
});

test('a seller rate limit ends the paired catalog operations and optional post navigation',async()=>{
 const start=src.indexOf('    let postManagementRateLimited = false;');
 const end=src.indexOf('    if((!batch||batch.last)&&published&&robeRailHandle',start);
 assert.ok(start>=0&&end>start);
 const calls=[];
 await vm.runInNewContext('(async()=>{'+src.slice(start,end)+'})()',{
  published:true,page:{},postPublishSource:{},preserveCreatePageForHuman:false,postPublishIdResult:{ok:true},batch:{last:true,deadlineAt:Infinity},rateLimitedHit:false,
  postNavigation:true,publicationHistorySaved:true,nome:'fixture',attId:'test',Date,Math,SESSION_LIMIT_MS:600000,cycleDeadline:Infinity,
  serverConfig:{readServerConfigEffective:()=>({robe:{}})},stepLog:{appendJSONL(){}},
  pruneZeroClicks:async()=>{calls.push('prune');return {reason:'rate_limited'}},
  renewEngaged:async()=>calls.push('renew'),robeNavigationFlow:{runStandaloneRoute:async()=>calls.push('navigate')},
  require:id=>{assert.equal(id,'./accountRateLimitGuard');return {trip:async()=>calls.push('quarantine')}}
 });
 assert.deepEqual(calls,['prune','quarantine']);
});
