'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const safety = require('./marketplacePostSafety');
const now = Date.parse('2026-12-19T20:00:00-03:00'), day = 86400000;
test('seller maintenance refuses accounts younger than seven full days and permits the boundary', () => {
  assert.equal(safety.eligibility({ createdAt: now - 7 * day + 1 }, 'account', now).reason, 'account_younger_than_7_days');
  assert.equal(safety.eligibility({ createdAt: now - 7 * day }, 'account', now).allowed, true);
  assert.equal(safety.eligibility({ createdAt: now - 10 * day }, 'account', now).allowed, true);
});
test('registration uses the existing manifest timestamp then the fixed profile name', () => {
  assert.equal(safety.eligibility({}, 'campinas-' + (now - 8 * day), now).allowed, true);
  assert.equal(safety.eligibility({ createdAt: now - day }, 'campinas-' + (now - 8 * day), now).allowed, false);
  assert.equal(safety.eligibility({}, 'unknown', now).reason, 'account_registration_unknown');
  assert.equal(safety.eligibility({ createdAt: now + day }, 'account', now).reason, 'account_registration_unknown');
});
test('account eligibility reads the canonical manifest and fails closed on read failure', async () => {
  assert.equal((await safety.accountEligibility('account', { now, readManifest: async () => ({ createdAt: now - 8 * day }) })).allowed, true);
  assert.equal((await safety.accountEligibility('account', { now, readManifest: async () => { throw Error('unavailable'); } })).reason, 'account_registration_unavailable');
});
test('both independent post-routine defaults are 35 percent and one to two items', () => {
  const { DEFAULTS } = require('./marketplacePostSettings');
  for (const kind of ['pruneZeroClicks', 'renewEngaged']) assert.deepEqual(DEFAULTS[kind], { enabled: true, chancePercent: 35, minItems: 1, maxItems: 2 });
});

test('a quarantined mature account remains excluded from seller maintenance', () => {
  assert.equal(safety.eligibility({ createdAt: now - 8 * day, robeRateLimitedUntil: now + 3600000 }, 'account', now).reason, 'robe_rate_limit_quarantine');
});

test('actual standalone renewal handler skips young accounts before opening or changing a browser', async () => {
  const fs = require('node:fs'), vm = require('node:vm'), source = fs.readFileSync(require.resolve('./worker'), 'utf8');
  const start = source.indexOf('async function runRenewListingsForProfile('), end = source.indexOf('  const ctrl = controllers.get(n);', start);
  const ctx = { Date, String, provisionAudit: { append() {} }, require: () => ({ accountEligibility: account => safety.accountEligibility(account, { manifest: { createdAt: now - 6 * day }, now }) }) };
  const run = vm.runInNewContext(source.slice(start, end) + "throw Error('browser_must_not_be_touched');}\nrunRenewListingsForProfile", ctx);
  const result = await run('account');
  assert.equal(result.reason, 'account_younger_than_7_days'); assert.equal(result.renewedCount, 0);
});
