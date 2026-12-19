'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, 'robe.js'), 'utf8');

for (const random of [0, .6, .99999]) {
  test('the actual shuffled composer retains title/photo evidence and repairs a condition reset (' + random + ')', async () => {
    const a = source.indexOf('    const photoSize = ', source.indexOf('async function startRobe('));
    const b = source.indexOf('    // LOCALIZAÇÃO', a);
    assert.ok(a > 0 && b > a, 'compose block located');
    const calls = [], rows = [];
    let condition = null;
    const context = {
      batchPolicy:require('./robeBatchPolicy'), serverConfig:{readServerConfigEffective:()=>({robe:{}})}, fotoUploaded: false, fotoNome: 'fixture.png', fotoPath: 'fixture.png', page: {}, composePlan: null, nome: 'fixture', attId: 'test',
      postingSize: 'G', pick: { usedScope: random === 0 ? 'root' : 'p' },
      pickRandomItemTitulo: size => {
        assert.equal(size, random === 0 ? null : 'p');
        return 'Título persistido';
      },
      robeNavigationFlow: require('./robeNavigationFlow').createNavigationFlow({ random: () => random }),
      findFileInputEverywhere: async () => ({ uploadFile: async () => calls.push('photos') }),
      waitBeforeComposeAction: async () => {}, sleep: async () => {}, jitter: () => 0,
      preencherTitulo: async (_page, title) => { assert.equal(title, 'Título persistido'); calls.push('title'); },
      preencherPreco: async () => calls.push('price'),
      selecionarCategoriaMoveis: async () => { calls.push('category'); condition = null; return { value: 'Móveis' }; },
      selecionarCondicaoNovo: async () => { calls.push('condition'); condition = 'Novo'; return { value: 'Novo' }; },
      _assertCategoriaApplied: async () => true,
      serverConfig: { readServerConfigEffective: () => ({ robe: { useItemDescriptionInAds: true } }) },
      preencherDescricaoItem: async () => { calls.push('description'); return { ok: true, len: 12 }; },
      stepLog: { appendJSONL: (_name, _kind, row) => rows.push(row) },
      require: name => {
        if (name === './robePhotoProcessor') return { withPreparedPhoto: (file, action) => action({ absPath: file }) };
        if (name === './uiCadence') return { pause: async () => {} };
        if (name === './photoUpload') return { watchPhotoUpload: () => ({ wait: async () => ({ ok: true }), cancel() {} }) };
        if (name === './robeCategory') return { conditionApplied: async (_page, value) => condition === value };
        throw Error('unexpected dependency: ' + name);
      }
    };
    const result = await vm.runInNewContext('(async()=>{' + source.slice(a, b) + ';return {titulo,uploaded:fotoUploaded};})()', context);
    assert.equal(result.titulo, 'Título persistido');
    assert.equal(result.uploaded, true);
    const order = rows.find(row => row.step === 'compose_field_order').order;
    assert.deepEqual(calls.slice(0, 6), [...order]);
    assert.equal(condition, 'Novo');
    assert.equal(rows.some(row => row.step === 'condition_revalidated'), order.indexOf('condition') < order.indexOf('category'));
  });
}

test('the actual successful path finishes the tail before Virtus sets work offline, then closes only Aba 1', async () => {
  const a = source.indexOf('    // Finish the optional work-tab tail');
  const b = source.indexOf('    // COMMIT no índice de fotos', a);
  const events = [], work = { offline: false }, main = {};
  const result = await vm.runInNewContext('(async()=>{' + source.slice(a, b) + ';return page;})()', {
    batch: null, page: work, postPublishSource: main, preserveCreatePageForHuman: false, published: true, postPublishIdResult: { ok: true },
    nome: 'fixture', attId: 'test', accountBrowser: { __ctVirtusProxy: {} },
    postNavigation: true, postManagementRateLimited: false,
    robeNavigationFlow: { runStandaloneRoute: async page => { assert.equal(page, work); assert.equal(page.offline, false); events.push('tail'); } },
    robeRailHandle: { withStage: true, checkVirtus: async () => { work.offline = true; events.push('virtus'); return { ok: true }; } },
    stepLog: { appendJSONL() {} },
    closeAccountWorkPage: async (_browser, page) => { assert.equal(page, work); events.push('close_work'); }
  });
  assert.equal(result, null);
  assert.deepEqual(events, ['tail', 'virtus', 'close_work']);
});

test('a page preserved for human intervention is neither navigated nor closed by the optional tail', async () => {
  const a = source.indexOf('    // Finish the optional work-tab tail'), b = source.indexOf('    // COMMIT no índice de fotos', a);
  const work = {};
  const result = await vm.runInNewContext('(async()=>{' + source.slice(a, b) + ';return page;})()', {
    batch: null, page: work, postPublishSource: {}, preserveCreatePageForHuman: true, published: true, postPublishIdResult: { humanRequired: true },
    robeRailHandle: null, accountBrowser: {},
    postNavigation: true, postManagementRateLimited: false,
    robeNavigationFlow: { runStandaloneRoute: () => assert.fail('human page navigation') },
    closeAccountWorkPage: () => assert.fail('human page closed')
  });
  assert.equal(result, work);
});

test('the actual renew entry uses a prelude only when opening Selling, before its existing readiness checks', async () => {
  const renew = fs.readFileSync(path.join(__dirname, 'marketplaceRenewListings.js'), 'utf8');
  const a = renew.indexOf('async function ensureSelling('), b = renew.indexOf('async function scrollToAgeThreshold(', a);
  for (const alreadySelling of [false, true]) {
    const events = [];
    const run = vm.runInNewContext(renew.slice(a, b) + ';ensureSelling', {
      SELLING_URL: 'https://www.facebook.com/marketplace/you/selling', NAV_TIMEOUT_MS: 120000,
      progress: async () => {}, waitForLabel: async () => { events.push('ready'); return true; },
      require: name => {
        if (name === './connectLane.js') return { withHeavyNav: async (_options, action) => action() };
        if (name === './robeNavigationFlow') return { beforeRenewal: async () => events.push('prelude') };
        if (name === './interactionReadiness') return { waitControl: async () => ({ ok: true }) };
        throw Error(name);
      }
    });
    await run({ evaluate: async () => alreadySelling, goto: async () => events.push('selling') });
    assert.deepEqual(events, alreadySelling ? ['ready'] : ['prelude', 'selling', 'ready']);
  }
});
