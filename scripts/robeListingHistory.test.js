'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const history = require('./robeListingHistory');
const NOW = Date.parse('2026-12-19T12:00:00-03:00');
const entry = (x = {}) => ({ title: 'Frete e Carreto', city: 'Curitiba', location: 'Hauer', size: 'P', publishedAt: NOW - 3600000, ...x });
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'robe-click-history-'));
  t.after(() => { assert(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep)); fs.rmSync(root, { recursive: true, force: true }); });
  return history.store('account', root);
}
test('30-day history is bounded, persistent, isolated, and keeps full publication metadata', async t => {
  const store = fixture(t);
  await store.record(entry({ listingId: '123' }), NOW);
  await store.record(entry({ title: 'Antigo', publishedAt: NOW - history.RETENTION_MS - 1 }), NOW);
  const rows = await store.read(NOW);
  assert.equal(rows.length, 1); assert.equal(rows[0].size, 'P'); assert.equal(rows[0].location, 'Hauer');
  assert.equal(rows[0].clicks, null); assert.equal((await store.read(NOW + history.RETENTION_MS + 1)).length, 0);
  assert.throws(() => history.store('../account'));
});
test('updates exact unique title/date matches; duplicate titles and unseen cards never gain invented clicks', async t => {
  const store = fixture(t);
  await store.record(entry({ listingId: '1' }), NOW);
  await store.observe([{ title: 'FRETE E CARRETO', date: '2026-12-19', clicks: 3 }], NOW);
  assert.equal((await store.read(NOW))[0].clicks, 3);
  await store.observe([{ title: 'Frete e Carreto', date: '2026-12-19', clicks: 0 }], NOW + 1000);
  assert.equal(history.engagedLocations(await store.read(NOW + 1000), 'Curitiba', NOW + 1000).has('hauer'), true);
  await store.record(entry({ listingId: '2', publishedAt: NOW - 1000 }), NOW);
  assert.equal((await store.observe([{ title: 'Frete e Carreto', date: '2026-12-19', clicks: 9 }], NOW)).updated, 0);
  const rows = await store.read(NOW); assert.equal(rows[0].clicks, 0); assert.equal(rows[1].clicks, null);
});
test('80/20 location choice keeps every unexplored location eligible and ignores expired or foreign-city evidence', () => {
  const rows = [entry({ clicks: 1, clicksAt: NOW })];
  const choices = ['Hauer', 'Centro', 'Batel'];
  let good = 0, other = 0;
  for (let i = 0; i < 10000; i++) {
    let calls = 0;
    const selected = history.chooseLocation(choices, 'Curitiba', rows, { now: NOW, random: () => calls++ ? .8 : (i + .5) / 10000 });
    if (selected === 'Hauer') good++; else other++;
  }
  assert.equal(good, 8000); assert.equal(other, 2000);
  assert.equal(history.chooseLocation(choices, 'Outra Cidade', rows, { now: NOW, random: () => .5 }), 'Centro');
  assert.equal(history.chooseLocation(['Centro', 'Batel'], 'Curitiba', rows, { now: NOW, random: () => .99 }), 'Batel');
});
test('serialized concurrent writes do not lose publications', async t => {
  const store = fixture(t);
  await Promise.all(Array.from({ length: 50 }, (_, i) => store.record(entry({ listingId: String(i), title: 'Título ' + i }), NOW)));
  assert.equal((await store.read(NOW)).length, 50);
});
