'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createPublishedHistoryStore, normalizeTitle, pruneEligibility } = require('./publishedHistory');
const HOUR = 3600000;
const at = Date.parse('2026-12-19T12:00:00-03:00');

test('18 hour boundary is exact and never deletes today or a listing with clicks', () => {
  const yesterday = { clicks: 0, ageDays: 1 };
  const entry = age => [{ title: normalizeTitle('Oferta de Peças'), publishedAt: at - age }];
  assert.equal(pruneEligibility(yesterday, ' OFERTA de  Peças ', entry(18 * HOUR - 1), at).eligible, false);
  assert.equal(pruneEligibility(yesterday, 'Oferta de Peças', entry(18 * HOUR), at).eligible, true);
  assert.equal(pruneEligibility({ clicks: 0, ageDays: 0 }, 'Oferta de Peças', entry(30 * HOUR), at).eligible, false);
  assert.equal(pruneEligibility({ clicks: 1, ageDays: 5 }, 'Oferta de Peças', [], at).eligible, false);
  assert.equal(pruneEligibility({ clicks: 0, ageDays: 2 }, 'Oferta de Peças', [], at).eligible, true);
});

test('unknown D-1 uses noon in São Paulo and no minimum engaged count', () => {
  const yesterday = { clicks: 0, ageDays: 1 };
  assert.equal(pruneEligibility(yesterday, 'Antigo', [], at - 1).eligible, false);
  assert.equal(pruneEligibility(yesterday, 'Antigo', [], at).eligible, true);
  assert.equal(pruneEligibility(yesterday, 'Antigo', [], at - 1).reason, 'legacy_before_noon');
});

test('same title uses its most recent known publication and preserves punctuation and accents', () => {
  const entries = [{ title: 'peças, novas', publishedAt: at - 22 * HOUR }, { title: 'peças, novas', publishedAt: at - 6 * HOUR }];
  assert.equal(pruneEligibility({ clicks: 0, ageDays: 1 }, 'Peças, Novas', entries, at).eligible, false);
  assert.notEqual(normalizeTitle('Peças'), normalizeTitle('Pecas'));
});

test('publication store isolates accounts, serializes writes and prunes 48 hours on read and save', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'published-history-'));
  try {
    const a = createPublishedHistoryStore('account_a', dir), b = createPublishedHistoryStore('account_b', dir);
    await a.record('Antigo', at - 49 * HOUR, at - 49 * HOUR);
    await Promise.all([a.record('Oferta A', at - HOUR, at), a.record('Oferta B', at - HOUR, at)]);
    assert.equal((await a.read(at)).length, 2);
    assert.deepEqual(await b.read(at), []);
    await a.record('  OFERTA   A ', at, at);
    const records = await a.read(at);
    assert.equal(records.length, 2);
    assert.equal(records.find(x => x.title === 'oferta a').publishedAt, at);
    assert.deepEqual(await a.read(at + 49 * HOUR), []);
    const file = path.join(dir, 'account_a', 'published_history.json');
    assert.deepEqual(JSON.parse(await fs.readFile(file)).entries, []);
    assert.equal((await fs.readdir(path.dirname(file))).some(x => x.endsWith('.tmp')), false);
    await fs.writeFile(file, 'broken json');
    await assert.rejects(a.read(at));
    assert.throws(() => createPublishedHistoryStore('../escape', dir));
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
