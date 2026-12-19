'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), vm = require('node:vm'), fs = require('node:fs');
const source = fs.readFileSync(require.resolve('./robe'), 'utf8'), policy = require('./robeBatchPolicy');
const start = source.indexOf('async function startRobe('), end = source.indexOf('async function startRobeItem(', start);
function fixture({ failAt = -1, throwAt = -1, window = false, quarantined = false, quarantineAfter = -1 } = {}) {
  const events = [], calls = [], counters = { open: 0, close: 0, cooldown: 0, pause: 0 };
  const manifest = { fp: {}, cookies: [], accountFlags: {} }, browser = { isConnected: () => true }, page = { isClosed: () => false };
  if (quarantined) manifest.robeRateLimitedUntil = Date.now() + require('./robeRateLimit').PAUSE_MS;
  const cfg = { postsPerBatchMin: 4, postsPerBatchMax: 4, postingWindow: { enabled: window } };
  const active = new Set();
  const rail = { browser, operationSnapshot: () => ({ healthy: true, batchSize: 4 }), beginPublication: i => events.push(['begin', i]), destroy: async () => { counters.close++; } };
  const run = vm.runInNewContext(source.slice(start, end) + '\nstartRobe', {
    batchPolicy: { ...policy, windowOpen: c => policy.windowOpen(c, Date.parse('2026-12-19T03:00:00-03:00')) }, activeBatches: active,
    serverConfig: { readServerConfigEffective: () => ({ robe: cfg }) }, Date, Math, sleep: async () => {},
    stepLog: { attemptId: () => 'batch', appendJSONL: (...args) => events.push(args.at(-1)) },
    manifestStore: { read: async () => manifest, update: async (_, action) => { counters.cooldown++; action(manifest); } },
    startRobeItem: async (same, name, pause, names, deletion, batch) => {
      assert.equal(same, browser); batch.onPage(page); calls.push(batch);
      if (batch.index === throwAt) throw Error('test_throw');
      if (batch.index === quarantineAfter) manifest.robeRateLimitedUntil = Date.now() + require('./robeRateLimit').PAUSE_MS;
      return batch.index === failAt ? { ok: false, published: false, error: 'publish_not_confirmed' } : { ok: true, published: true, city: 'Curitiba' };
    },
    require: name => {
      if (name === './robeRateLimit') return require('./robeRateLimit');
      if (name === './mobilePublishProxy') return { readSettings: () => ({ enabled: true }) };
      if (name === './robeRail') return { openRobeRail: async options => { counters.open++; assert.equal(options.batchSize, 4); return rail; } };
      if (name === './marketplaceIdentityState') return { holdUntil: () => 0 };
      if (name === './accountSecurityGate') return { fromFlags: () => null };
      if (name === './fileStore') return { desiredPath: 'fixture', readJsonSafe: () => ({ perfis: { account: { active: true } } }) };
      if (name === './uiCadence') return { pause: async same => { assert.equal(same, page); counters.pause++; } };
      throw Error(name);
    }
  });
  return { run: () => run(browser, 'account', 3600000, []), calls, counters, active, events };
}
test('actual Robe wrapper holds exactly one browser/rail for four confirmed items and applies cooldown once at the end', async () => {
  const f = fixture(), r = await f.run();
  assert.equal(r.publishedCount, 4); assert.equal(r.complete, true);
  assert.deepEqual(f.counters, { open: 1, close: 1, cooldown: 1, pause: 3 });
  assert.equal(f.calls[0].index, 0); assert.equal(f.calls[3].last, true); assert.equal(f.active.size, 0);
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
  assert.equal(r.reason, 'posting_window_closed'); assert.equal(closed.counters.open, 0); assert.equal(closed.counters.cooldown, 0);
});

test('quarantine prevents proxy admission and stops the remaining batch without losing a confirmed item', async () => {
  const held = fixture({ quarantined: true }), skipped = await held.run();
  assert.equal(skipped.reason, 'rate_limited'); assert.equal(held.counters.open, 0);
  const started = fixture({ quarantineAfter: 0 }), partial = await started.run();
  assert.equal(partial.reason, 'rate_limited'); assert.equal(partial.publishedCount, 1);
  assert.equal(started.calls.length, 1); assert.equal(started.counters.close, 1); assert.equal(started.active.size, 0);
});
