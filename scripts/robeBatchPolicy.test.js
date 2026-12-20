'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const policy = require('./robeBatchPolicy');
test('batch defaults, validation, and independent partial price settings', () => {
  assert.equal(policy.normalize().postsPerBatchMin, 3); assert.equal(policy.normalize().postsPerBatchMax, 10);
  const config = require('./serverConfig');
  const n = config.buildNormalizedConfig({ robe: { price: { min: 20, max: 120 }, postsPerBatchMin: 1, postsPerBatchMax: 1 } });
  assert.deepEqual(n.robe.price, { enabled: true, min: 20, max: 120, step: 10, zeroWeightPercent: 35 });
  for (const robe of [{ postsPerBatchMin: 0 }, { postsPerBatchMax: 21 }, { postsPerBatchMin: 5, postsPerBatchMax: 2 },
    { price: { step: 0 } }, { price: { min: 81, max: 80 } }, { price: { enabled: 'no' } },
    { postingWindow: { startMinute: 20, endMinute: 20 } }]) {
    assert.equal(config.validateServerConfigPayload({ robe }).ok, false, JSON.stringify(robe));
  }
});

test('11, 12 and 20 are valid batch maxima; 21 is rejected rather than silently saved as 20', () => {
  const config = require('./serverConfig');
  for (const max of [11, 12, 20]) {
    const robe = { postsPerBatchMin: 5, postsPerBatchMax: max };
    assert.equal(config.validateServerConfigPayload({ robe }).ok, true);
    assert.equal(config.buildNormalizedConfig({ robe }).robe.postsPerBatchMax, max);
    assert.equal(policy.drawCount(robe, () => .999999), max);
  }
  assert.equal(config.validateServerConfigPayload({ robe: { postsPerBatchMin: 5, postsPerBatchMax: 21 } }).ok, false);
  assert.equal(policy.batchBudgetMs(20), 20 * (1200000 + 420000 + 300000) + 4080000 + 19 * 40000 + 60000);
});
test('São Paulo posting window includes 07:00 and excludes 23:00; overnight and 24h work', () => {
  const at = clock => Date.parse('2026-12-19T' + clock + '-03:00');
  for (const [clock, open] of [['06:59:59', false], ['07:00:00', true], ['22:59:59', true], ['23:00:00', false], ['23:59:59', false]]) {
    assert.equal(policy.windowOpen({}, at(clock)), open);
  }
  const overnight = { postingWindow: { startMinute: 22 * 60, endMinute: 6 * 60 } };
  assert.equal(policy.windowOpen(overnight, at('23:00:00')), true); assert.equal(policy.windowOpen(overnight, at('05:00:00')), true);
  assert.equal(policy.windowOpen(overnight, at('12:00:00')), false);
  assert.equal(policy.windowOpen({ postingWindow: { enabled: false } }, at('03:00:00')), true);
});
test('price grid is exactly 35% zero and 65% equally divided over 10..80; no out-of-range values', () => {
  const counts = new Map();
  for (let i = 0; i < 100000; i++) { const p = policy.drawPrice({}, () => (i + .5) / 100000); counts.set(p, (counts.get(p) || 0) + 1); }
  assert.equal(counts.size, 9); assert.equal(counts.get(0), 35000);
  for (let p = 10; p <= 80; p += 10) assert.equal(counts.get(p), 8125);
  for (let i = 0; i < 1100; i++) {
    const p = policy.drawPrice({ price: { min: 20, max: 120 } }, () => (i + .5) / 1100);
    assert(p >= 20 && p <= 120 && p % 10 === 0);
    assert.equal(policy.drawPrice({ price: { enabled: false } }, () => .9), 0);
  }
});
test('sequential batch waits for every confirmation, stops on an unknown result, and reports the partial count', async () => {
  let running = 0, calls = 0;
  const result = await policy.executeBatch({ count: 4, publish: async ({ index }) => {
    assert.equal(++running, 1); await Promise.resolve(); running--; calls++;
    return index === 1 ? { ok: false, published: false, error: 'publish_not_confirmed' } : { ok: true, published: true };
  } });
  assert.equal(calls, 2); assert.equal(result.publishedCount, 1); assert.equal(result.complete, false); assert.equal(result.ok, false);
});
test('an ID stop preserves the confirmed post count without claiming that the whole batch completed', async () => {
  const result = await policy.executeBatch({ count: 4, publish: async () => ({ ok: true, published: true, batchStop: 'identity_review' }) });
  assert.equal(result.ok, true); assert.equal(result.complete, false); assert.equal(result.partial, true); assert.equal(result.publishedCount, 1);
});
test('a pause arriving between two posts is checked again before opening the next form', async () => {
  let paused = false, posts = 0;
  const result = await policy.executeBatch({ count: 4, shouldStop: async () => paused ? 'profile_paused' : null,
    between: async () => { paused = true; }, publish: async () => { posts++; return { ok: true, published: true }; } });
  assert.equal(posts, 1); assert.equal(result.publishedCount, 1); assert.equal(result.reason, 'profile_paused');
});
test('budget includes every slow posting and ID phase, final routines and release margin', () => {
  assert.equal(policy.batchBudgetMs(4), 4 * (1200000 + 420000 + 300000) + 4080000 + 3 * 40000 + 60000);
  assert.equal(policy.batchBudgetMs(10), 395 * 60000);
  assert.throws(() => policy.batchBudgetMs(21));
  const plan = { maxBatchSize: 20, itemMinSeconds: 1200, itemIdSeconds: 420, setupSeconds: 300, betweenItemSeconds: 40, finalPhaseSeconds: 4080, marginSeconds: 60 };
  assert.doesNotThrow(() => policy.assertProxyCapability(plan, 4));
  assert.throws(() => policy.assertProxyCapability(null, 4), /authority_upgrade_required/);
  assert.throws(() => policy.assertProxyCapability({ ...plan, finalPhaseSeconds: 600 }, 4), /budget_upgrade_required/);
});
