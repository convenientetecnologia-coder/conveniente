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

test('real seller labels strip price and stock metadata while preserving commas in the title', async t => {
  const store = fixture(t);
  for (const [i, title] of ['Frete e Carreto', 'Mudança, Aqui e Agora', 'Carreto Rápido', 'Frete Grátis Hoje'].entries()) {
    await store.record(entry({ title, listingId: String(i) }), NOW);
  }
  const labels = [
    'Frete e Carreto, R$ 80, Em estoque, Anunciado em 19/12, Anunciado no Marketplace, 2 cliques no classificado',
    'Mudança, Aqui e Agora, R$1.896,00, Em estoque, Anunciado em 19/12, Anunciado no Marketplace, 1 clique no classificado',
    'Carreto Rápido, Grátis, Disponível, Anunciado em 19/12, Anunciado no Marketplace, 3 cliques no classificado',
    'Frete Grátis Hoje, R$0, Em estoque, Anunciado em 19/12, Anunciado no Marketplace, 0 cliques no classificado'
  ];
  const cards = history.cardsFromLabels(labels, NOW);
  assert.deepEqual(cards.map(card => card.title), ['Frete e Carreto', 'Mudança, Aqui e Agora', 'Carreto Rápido', 'Frete Grátis Hoje']);
  assert.equal((await store.observe(cards, NOW)).updated, 4);
  assert.deepEqual((await store.read(NOW)).map(row => row.clicks), [2, 1, 3, 0]);
  assert.equal(history.engagedLocations(await store.read(NOW), 'Curitiba', NOW).has('hauer'), true);
});

test('labels with invalid clicks or dates cannot create positive location evidence', async t => {
  const store = fixture(t); await store.record(entry(), NOW);
  const cards = history.cardsFromLabels([
    'Frete e Carreto, R$80, Em estoque, Anunciado em 31/11, 3 cliques no classificado',
    'Frete e Carreto, R$80, Em estoque, Anunciado em 19/12, muitos cliques no classificado',
    'Frete e Carreto, R$80, Em estoque, Anunciado em 19/12, Anunciado em 18/12, 3 cliques no classificado',
    null
  ], NOW);
  assert.deepEqual(cards, []); assert.equal((await store.observe(cards, NOW)).updated, 0);
  assert.equal((await store.read(NOW))[0].clicks, null);
});

test('the production post-publication click read is independent of delete and renew switches', async () => {
  const vm = require('node:vm');
  const source = fs.readFileSync(path.join(__dirname, 'robe.js'), 'utf8');
  const a = source.indexOf('    if (batch && published && !preserveCreatePageForHuman');
  const b = source.indexOf('    let postManagementRateLimited', a);
  assert(a > 0 && b > a);
  const observed = [];
  const context = { batch: { last: true }, published: true, preserveCreatePageForHuman: false,
    postPublishIdResult: { ok: true }, page: { url: () => 'https://www.facebook.com/marketplace/you/selling' },
    nome: 'account', attId: 'attempt', require: name => require(name),
    serverConfig: { readServerConfigEffective: () => ({ robe: { pruneZeroClicks: { enabled: false }, renewEngaged: { enabled: false } } }) },
    listingHistory: { refreshFromPage: async (_page, account) => { observed.push(account); return { updated: 1 }; } },
    stepLog: { appendJSONL() {} }
  };
  await vm.runInNewContext('(async()=>{' + source.slice(a, b) + '})()', context);
  assert.deepEqual(observed, ['account']);
});
