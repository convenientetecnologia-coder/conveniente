'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), vm = require('node:vm'), fs = require('node:fs');
const source = fs.readFileSync(require.resolve('./robe'), 'utf8'), policy = require('./robeBatchPolicy');
const start = source.indexOf('async function startRobe('), end = source.indexOf('async function startRobeItem(', start);
function fixture({ failAt = -1, throwAt = -1, window = false, quarantined = false, quarantineAfter = -1, baseCount = 4, light = false, flags = {ativo:false}, random = () => 0, pendingAfter=-1, unknownInbox=false,unified=false,prepareUnified=false,retryFailures={} } = {}) {
  const events = [], calls = [], counters = { open: 0, close: 0, cooldown: 0, pause: 0 };
  const manifest = { fp: {}, cookies: [], accountFlags: {} }, browser = { isConnected: () => true }, page = { isClosed: () => false };
  if (quarantined) manifest.robeRateLimitedUntil = Date.now() + require('./robeRateLimit').PAUSE_MS;
  manifest.robeRhythm={proxima_rodada_leve:light};
  const count = flags.ativo!==false && flags.modo_leve_ativo!==false && light ? Math.max(1,Math.floor(baseCount/2)) : baseCount;
  const cfg = { postsPerBatchMin: baseCount, postsPerBatchMax: baseCount, postingWindow: { enabled: window }, config_ritmo:flags };
  const when = Date.parse('2026-12-19T03:00:00-03:00');
  const store = { read:async()=>manifest,update:async(_name,action)=>{const before=Number(manifest.robeCooldownUntil)||0;action(manifest);if(manifest.robeCooldownUntil>before)counters.cooldown++;return manifest;} };
  const rhythm = require('./robeRhythm').createRhythm({store,clock:()=>when,random,onEvent() {}});
  const active = new Set();
  const replies=[];let releaseWork;
  if(unified)browser.__ctUnifiedDirect={ui:require('./accountDirectUi').create()};
  let currentBatchSize=count;
  const rail = { browser, operationSnapshot: () => ({ healthy: true, batchSize: currentBatchSize }), beginPublication: i => events.push(['begin', i]), destroy: async () => { counters.close++;await releaseWork?.(); } };
  const run = vm.runInNewContext(source.slice(start, end) + '\nstartRobe', {
    batchPolicy: { ...policy, windowOpen: c => policy.windowOpen(c, Date.parse('2026-12-19T03:00:00-03:00')) }, activeBatches: active,
    serverConfig: { readServerConfigEffective: () => ({ robe: cfg }) }, Date:{now:()=>when}, Math, sleep: async () => {},
    stepLog: { attemptId: () => 'batch', appendJSONL: (...args) => events.push(args.at(-1)) },
    manifestStore: store,
    startRobeItem: async (same, name, pause, names, deletion, batch) => {
      assert.equal(same, browser); batch.onPage(page); calls.push(batch);
      if (batch.index === throwAt) throw Error('test_throw');
      if (batch.index === quarantineAfter) manifest.robeRateLimitedUntil = Date.now() + require('./robeRateLimit').PAUSE_MS;
      if (batch.index === pendingAfter) require('./robeBatchSignal').begin(browser,'account').inboundDuringBatch=true;
      if(batch.retryAttempt<=(retryFailures[batch.index]||0))return {ok:false,published:false,error:'photo_upload_unconfirmed:photo_preview_unconfirmed',retryable:true};
      if(unified&&batch.index===0)replies.push(browser.__ctUnifiedDirect.ui.run(()=>{events.push('reply_sent');return {ok:true};},{reply:true}));
      return batch.index === failAt ? { ok: false, published: false, error: 'publish_not_confirmed' } : { ok: true, published: true, city: 'Curitiba' };
    },
    require: name => {
      if (name === './robeRhythm') return rhythm;
      if (name === './robeItemRetry') return require('./robeItemRetry');
      if (name === './robeWindowCooldown') return {reschedule:(account,options)=>require('./robeWindowCooldown').reschedule(account,{...options,clock:()=>when,random:()=>0,onEvent(){}})};
      if (name === './robeRateLimit') return require('./robeRateLimit');
      if (name === './accountDirectSession') return {enabled:()=>prepareUnified,prepare:async()=>{events.push('prepared_shared_page');browser.__ctUnifiedDirect={ui:require('./accountDirectUi').create()};}};
      if (name === './mobilePublishProxy') return { readSettings: () => ({ enabled: true }) };
      if (name === './robeRail') return { openRobeRail: async options => { counters.open++; if(browser.__ctUnifiedDirect)releaseWork=await browser.__ctUnifiedDirect.ui.acquireWork();assert.equal(options.batchSize,manifest.robeRhythm.round.remaining||count);currentBatchSize=options.batchSize;return rail; } };
      if (name === './marketplaceIdentityState') return { holdUntil: () => 0 };
      if (name === './accountSecurityGate') return { fromFlags: () => null };
      if (name === './fileStore') return { desiredPath: 'fixture', readJsonSafe: () => ({ perfis: { account: { active: true } } }) };
      if (name === './uiCadence') return { wait: async same => { assert.equal(same, page); counters.pause++; } };
      if (name === './robeBatchInboxProbe') throw Error('inbox_probe_must_never_run');
      if (name === './robeBatchSignal') return require('./robeBatchSignal');
      if (name === './virtusReplyCadence') return {hasPending:()=>false};
      throw Error(name);
    },jitter:()=>2500
  });
  return { run: () => run(browser, 'account', 3600000, []), calls, counters, active, events,manifest,replies,browser };
}
test('actual Robe wrapper holds exactly one browser/rail for four confirmed items and applies cooldown once at the end', async () => {
  const f = fixture(), r = await f.run();
  assert.equal(r.publishedCount, 4); assert.equal(r.complete, true);
  assert.deepEqual(f.counters, { open: 1, close: 1, cooldown: 1, pause: 3 });
  assert.equal(f.calls[0].index, 0); assert.equal(f.calls[3].last, true); assert.equal(f.active.size, 0);
});
test('a direct account without a running Virtus installs the shared session before admitting the whole batch',async()=>{
 const f=fixture({prepareUnified:true,baseCount:6}),r=await f.run();assert.equal(r.complete,true);assert.equal(r.publishedCount,6);assert.equal(f.counters.open,1);assert.equal(f.events[0],'prepared_shared_page');assert.equal(f.browser.__ctUnifiedDirect.ui.workActive(),false);
});

test('actual runtime retries a failed fourth item, completes the batch and draws only one final cooldown',async()=>{
 const f=fixture({baseCount:6,retryFailures:{3:2}}),r=await f.run();
 assert.equal(r.complete,true);assert.equal(r.publishedCount,6);assert.equal(f.calls.length,8);
 assert.deepEqual(f.calls.filter(x=>x.index===3).map(x=>x.retryAttempt),[1,2,3]);
 assert.equal(f.counters.cooldown,1);assert.equal(f.counters.open,1);assert.equal(f.counters.close,1);
 assert.equal(f.events.filter(e=>e.step==='robe_item_retry_recovered').length,1);
});
test('direct shared session answers a ready CT reply after publish_ok and resumes the remaining batch in the same browser',async()=>{
 const f=fixture({unified:true,pendingAfter:0}),result=await f.run();
 assert.equal(result.publishedCount,4);assert.equal(result.inboundDuringBatch,false);
 assert.equal(f.calls.length,4);assert.equal((await f.replies[0]).ok,true);
 assert(f.events.indexOf('reply_sent')<f.events.findIndex(row=>Array.isArray(row)&&row[0]==='begin'&&row[1]===2));
 assert.equal(f.browser.isConnected(),true);assert.equal(f.browser.__ctUnifiedDirect.ui.workActive(),false);
 assert.equal(f.counters.open,1);assert.equal(f.counters.cooldown,1);
});
test('unknown second post stops the actual wrapper and releases its single rail', async () => {
  const f = fixture({ failAt: 1 }), r = await f.run();
  assert.equal(f.calls.length, 2); assert.equal(r.publishedCount, 1); assert.equal(r.ok, false);
  assert.equal(f.counters.close, 1); assert.equal(f.active.size, 0);
});
test('two simultaneous starts for one account cannot acquire two batch reservations', async () => {
  const f = fixture(), results = await Promise.all([f.run(), f.run()]);
  assert.equal(f.counters.open, 1); assert.equal(f.counters.close, 1);
  assert.equal(results.filter(r => r.reason === 'batch_already_active').length, 1);
  assert.equal(results.filter(r => r.publishedCount === 4).length, 1);
});
test('exception releases the rail and active-account marker; closed window never acquires a chair', async () => {
  const f = fixture({ throwAt: 1 }); await assert.rejects(f.run(), /test_throw/);
  assert.equal(f.counters.close, 1); assert.equal(f.active.size, 0);
  const closed = fixture({ window: true }), r = await closed.run();
  assert.equal(r.reason, 'posting_window_closed'); assert.equal(closed.counters.open, 0); assert.equal(closed.counters.cooldown, 1);
});

test('quarantine prevents proxy admission and stops the remaining batch without losing a confirmed item', async () => {
  const held = fixture({ quarantined: true }), skipped = await held.run();
  assert.equal(skipped.reason, 'rate_limited'); assert.equal(held.counters.open, 0);
  const started = fixture({ quarantineAfter: 0 }), partial = await started.run();
  assert.equal(partial.reason, 'rate_limited'); assert.equal(partial.publishedCount, 1);
  assert.equal(started.calls.length, 1); assert.equal(started.counters.close, 1); assert.equal(started.active.size, 0);
});

test('actual wrapper admits only the reduced batch and reserves its matching proxy budget',async()=>{
 const f=fixture({baseCount:5,light:true,flags:{ativo:true,dayoff_ativo:false,pular_disparo_ativo:false}}),r=await f.run();
 assert.equal(r.publishedCount,2);assert.equal(r.complete,true);assert.equal(f.calls.length,2);assert.equal(f.counters.pause,1);
 const start=f.events.find(e=>e.step==='robe_batch_start');assert.equal(start.target,2);assert.equal(start.baseCount,5);assert.equal(start.light,true);
 assert.equal(f.counters.open,1);assert.equal(f.counters.close,1);assert.equal(f.counters.cooldown,1);
});
test('Day-Off and skip never acquire a proxy or open the posting form',async()=>{
 for(const flags of [{ativo:true,dayoff_ativo:true,dayoff_chance:100},{ativo:true,dayoff_ativo:false,pular_disparo_ativo:true,pular_disparo_chance:100}]){
  const f=fixture({flags}),r=await f.run();assert.equal(r.skipped,true);assert.equal(r.published,false);
  assert.equal(f.counters.open,0);assert.equal(f.calls.length,0);assert.equal(f.counters.cooldown,1);
 }
});

test('a real signal finishes the current publication, discards the balance and draws cooldown before releasing 5G',async()=>{
 const f=fixture({pendingAfter:0}),first=await f.run();
 assert.equal(first.publishedCount,1);assert.equal(first.inboundDuringBatch,true);assert.equal(first.discardedCount,3);
 assert.equal(f.manifest.robeRhythm.round,null);assert.equal(f.manifest.robeRhythm.lastEvent.publishedCount,1);
 assert.equal(f.counters.cooldown,1);assert.equal(f.counters.close,1);assert.equal(f.active.size,0);
 const next=await f.run();assert.equal(next.reason,'cooldown');assert.equal(f.calls.length,1);assert.equal(f.counters.open,1);
});
test('no inbox query or DOM uncertainty can stop a batch without a real inbound signal',async()=>{
 const f=fixture({unknownInbox:true}),r=await f.run();
 assert.equal(r.inboundDuringBatch,false);assert.equal(r.complete,true);assert.equal(f.calls.length,4);assert.equal(f.counters.cooldown,1);
});

for(const inbound of [true,false])test(`post-publication uses the current 5G browser signal when the previous direct browser is different: inbound=${inbound}`,async()=>{
 const previous={},work={},signal=require('./robeBatchSignal'),events=[];let idCalls=0;
 signal.begin(work,'fixture').inboundDuringBatch=inbound;
 const a=source.indexOf('    // Pós-publish: dismiss upsell'),b=source.indexOf('    if (batch && published',a);
 assert.ok(a>=0&&b>a);
 await vm.runInNewContext('(async()=>{'+source.slice(a,b)+'})()',{
  page:{},accountBrowser:previous,browser:work,nome:'fixture',titulo:'title',cidadePerfil:'city',attId:'test',
  batch:{last:false},postPublishIdResult:null,Date,
  robePostPublishId:{runRobeAutoId:async()=>{idCalls++;return{ok:true}}},
  require:name=>{assert.equal(name,'./robeBatchSignal');return signal},
  stepLog:{appendJSONL:(_n,_s,row)=>events.push(row)}
 });
 assert.equal(idCalls,inbound?0:1);
 const event=events.find(e=>e.step==='post_publish_id');assert.ok(event);
 if(inbound){assert.equal(event.skipped,true);assert.equal(event.reason,'inbound_during_batch');}
 else assert.equal(event.ok,true);
});
