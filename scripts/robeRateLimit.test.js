'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm');
const rate = require('./robeRateLimit'), now = Date.parse('2026-12-19T20:00:00-03:00');
test('both temporary-block phrases are recognized without treating arbitrary blocked text as evidence', () => {
  for (const phrase of ['Você está bloqueado temporariamente', 'Você está temporariamente bloqueado']) assert.equal(rate.temporaryBlockText(phrase), true);
  assert.equal(rate.temporaryBlockText('Produto bloqueado e disponível temporariamente'), false);
});
test('quarantine draws 60-120 minutes and preserves credentials and identity', () => {
  const manifest = { virtus: 'on', accountFlags: {}, fp: { stable: true }, cookies: ['fixture'], robeCooldownUntil: now + 60000 };
  const result = rate.apply(manifest, { now, source: 'seller',random:()=>0 });
  assert.equal(result.robeRateLimitedUntil, now + 3600000);
  assert.equal(result.robeCooldownUntil, result.robeRateLimitedUntil);
  assert.equal(rate.until(result, result.robeRateLimitedUntil), 0);
  assert.equal(result.virtus, 'on'); assert.deepEqual(result.accountFlags, {});
  assert.deepEqual(result.fp, { stable: true }); assert.deepEqual(result.cookies, ['fixture']);
});
test('repeated evidence cannot shorten quarantine or a longer independent hold', () => {
  const m = rate.apply({ robeCooldownUntil: now + 24 * 3600000, robePauseReason: 'limit_posting' }, { now,random:()=>0 });
  assert.equal(m.robePauseReason, 'limit_posting'); assert.equal(m.robeCooldownUntil, now + 24 * 3600000);
  rate.apply(m, { now: now + 60000 }); assert.equal(m.robeRateLimitedUntil, now + rate.PAUSE_MS);
});
test('pause persists before reporting success and propagates persistence failure', async () => {
  const events = []; let m = {};
  await rate.pause('account', { now, source: 'seller',random:()=>0, store: { update: async (_, fn) => { m = fn(m); return m; } }, onEvent: e => events.push(e) });
  assert.equal(m.robeRateLimitedUntil, now + rate.PAUSE_MS); assert.equal(events.length, 1);
  await assert.rejects(rate.pause('account', { now, store: { update: async () => { throw Error('disk_failure'); } } }), /disk_failure/);
  await assert.rejects(rate.pause('account', { now, store: { update: async (_, fn) => { fn({}); } }, onEvent: e => events.push(e) }), /rate_limit_quarantine_persistence_unconfirmed/);
  assert.equal(events.length, 1);
});
test('actual Virtus navigation guard skips auxiliary routes before semaphore or action and does not touch messaging', async () => {
  const source = fs.readFileSync(require.resolve('./worker'), 'utf8');
  const start = source.indexOf('async function runDirectVirtusNavigation('), end = source.indexOf('const directTaskWakes', start);
  let semaphore = 0;
  const ctx = { ROUTE_BUDGET_MS: 480000, manifestStore: { read: async () => ({ robeRateLimitedUntil: Date.now() + rate.PAUSE_MS }) }, require: name => { assert.equal(name, './robeRateLimit'); return rate; }, Date, provisionAudit: { append() {} } };
  const run = vm.runInNewContext(source.slice(start, end) + '\nrunDirectVirtusNavigation', ctx);
  const result = await run('account', {}, {}, 'entry', () => { semaphore++; });
  assert.equal(result.reason, 'robe_rate_limit_quarantine'); assert.equal(semaphore, 0);
});

test('actual post-management integration stops before renewal and persists quarantine after a rate-limit result', async () => {
  const source = fs.readFileSync(require.resolve('./robe'), 'utf8');
  const start = source.indexOf('let postManagementRateLimited = false;'), end = source.indexOf('    if(browser.__ctUnifiedDirect?.ui.pending())', start);
  assert(start >= 0 && end > start, 'post-management integration must be extracted as a complete block');
  let renewCalls = 0, pauses = 0;
  const ctx = { browser: {}, batch: { last: true, deadlineAt: Date.now() + 600000 }, published: true, page: {}, postPublishSource: {}, preserveCreatePageForHuman: false, postPublishIdResult: null,
    cycleDeadline: Date.now() + 1200000, SESSION_LIMIT_MS: 600000, Date, Math, rateLimitedHit: false, publicationHistorySaved: true, nome: 'account', attId: 'attempt',
    serverConfig: { readServerConfigEffective: () => ({ robe: {} }) }, pruneZeroClicks: async () => ({ reason: 'rate_limited' }), renewEngaged: async () => { renewCalls++; },
    stepLog: { appendJSONL() {} }, require: name => { if(name==='./robeBatchSignal')return {pending:()=>false};assert.equal(name, './accountRateLimitGuard'); return { trip: async () => { pauses++; } }; } };
  await vm.runInNewContext('(async()=>{' + source.slice(start, end) + '})()', ctx);
  assert.equal(pauses, 1); assert.equal(renewCalls, 0); assert.equal(ctx.rateLimitedHit, true);
});

test('operator Play cannot clear an active quarantine and becomes available after expiry', () => {
  const release = require('./robeManualRelease').releaseRobeCooldownForOperator;
  const m = rate.apply({}, { now,random:()=>0 });
  assert.equal(release(m, { now }).blockedReason, 'rate_limited');
  assert.equal(release(m, { now: now + rate.PAUSE_MS }).released, true);
});

test('an asynchronous composer warning blocks subsequent interactions before persistence completes', async () => {
  const source = fs.readFileSync(require.resolve('./robe'), 'utf8');
  const start = source.indexOf('async function applyLimitPostingAndAbort('), end = source.indexOf('// Helpers', start);
  const body = source.slice(start, source.indexOf("  logger.warn('[ROBE] Limit posting", start));
  const page = {}; let releaseWrite, closed = false;
  const pending = new Promise(resolve => { releaseWrite = resolve; });
  const budget = require('./interactionBudget');
  const run = vm.runInNewContext(body + '}\napplyLimitPostingAndAbort', { Date, Error, Object,
    require: name => name === './interactionBudget' ? budget : name==='./accountRateLimitGuard'?{trip:async()=>pending}:rate,
    stepLog: { appendJSONL() {} }, safeClosePage: async () => { closed = true; } });
  const executing = run({ page, nome: 'account', overlaySnapshot: { h2: 'Você está temporariamente bloqueado' } });
  assert.equal(page.__ctRobeRateLimited, true); assert.ok(budget.pageDeadline(page) <= Date.now());
  releaseWrite(); await assert.rejects(executing, error => error.ROBE_RATE_LIMITED === true);
  assert.equal(closed, true); assert.equal(page.__ctRobeRateLimitedPersisted, true);
  budget.clearPageDeadline(page);
});
