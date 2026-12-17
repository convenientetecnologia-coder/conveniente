'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { spawn } = require('node:child_process');
const composer = require('./descricaoComposer');
const matrix = JSON.parse(fs.readFileSync(composer.MATRIX_PATH, 'utf8'));
const source = fs.readFileSync(path.join(__dirname, 'robe.js'), 'utf8');

function memoryComposer(namespace = composer.PREVIEW_NAMESPACE) {
  let sequence = 0n;
  return composer.createComposer({ namespace, reserve: () => {
    const first = sequence; sequence += 256n; return { first, end: sequence };
  } });
}
function inspectDescription(text) {
  assert.ok(text.length >= 260 && text.length <= 480);
  assert.equal(text, text.replace(/\s+/gu, ' ').trim());
  assert.equal(/(?<!\p{L})(?:fretes?|carretos?|mudanças?|transportes?|mantas?|cordas?|caminh(?:ão|ões)|furg(?:ão|ões)|utilitários?|carretinhas?|freteiros?)(?!\p{L})/iu.test(text), false);
  assert.notEqual(text, text.toUpperCase());
  const m1 = matrix.M1.find(part => text.includes(part));
  const m2 = matrix.M2.find(part => text.includes(part));
  const m4 = matrix.M4.find(part => text.includes(part));
  const closing = matrix.closings.find(part => text.endsWith(part));
  assert.ok(m1 && m2 && m4 && closing, 'all five components present');
  const catalogStart = text.indexOf(m4), itemStart = catalogStart + m4.length + 1;
  const list = text.slice(itemStart, text.indexOf('.', itemStart));
  let items;
  for (const last of matrix.items) {
    const suffix = ' e ' + last;
    if (!list.endsWith(suffix)) continue;
    const candidate = [...list.slice(0, -suffix.length).split(', '), last];
    if (candidate.length >= 6 && candidate.length <= 8 && candidate.every(item => matrix.items.includes(item))) { items = candidate; break; }
  }
  assert.ok(items, 'six to eight approved physical items');
  assert.equal(new Set(items).size, items.length);
  const order = [['M1', text.indexOf(m1)], ['M2', text.indexOf(m2)], ['catalog', catalogStart], ['closing', text.lastIndexOf(closing)]]
    .sort((a, b) => a[1] - b[1]).map(row => row[0]);
  assert.ok(matrix.structures.some(structure => JSON.stringify(structure) === JSON.stringify(order)));
  return { m1, m2, m4, closing, items, order: order.join(',') };
}

test('10000 consecutive dynamic descriptions are unique, complete, clean and use all matrices and six structures', async () => {
  const stream = memoryComposer(), texts = new Set(), sets = { m1: new Set(), m2: new Set(), m4: new Set(), closing: new Set(), items: new Set(), order: new Set() };
  for (let i = 0; i < 10000; i++) {
    const text = await stream.nextDescription();
    assert.equal(texts.has(text), false); texts.add(text);
    const parts = inspectDescription(text);
    for (const key of ['m1', 'm2', 'm4', 'closing', 'order']) sets[key].add(parts[key]);
    for (const item of parts.items) sets.items.add(item);
  }
  assert.equal(texts.size, 10000);
  assert.deepEqual(Object.fromEntries(Object.entries(sets).map(([key, value]) => [key, value.size])),
    { m1: 30, m2: 30, m4: 25, closing: 30, items: 52, order: 6 });
  assert.ok(fs.statSync(composer.MATRIX_PATH).size < 20000, 'compact matrices, not a materialized pool');
});

function tempDirectory() { return fs.mkdtempSync(path.join(os.tmpdir(), 'descricao-composer-test-')); }
function cleanDirectory(dir) { for (const name of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, name)); fs.rmdirSync(dir); }
test('concurrent instances, restart and recovery from corrupt primary never reuse a reserved description', async () => {
  const dir = tempDirectory(), statePath = path.join(dir, 'state.json');
  try {
    const workers = Array.from({ length: 6 }, () => composer.createComposer({ namespace: 42, statePath }));
    const first = await Promise.all(Array.from({ length: 1200 }, (_, index) => workers[index % workers.length].nextDescription()));
    assert.equal(new Set(first).size, 1200);
    fs.writeFileSync(statePath, '{broken');
    const restarted = composer.createComposer({ namespace: 42, statePath });
    for (let i = 0; i < 300; i++) first.push(await restarted.nextDescription());
    assert.equal(new Set(first).size, 1500);
    assert.equal(fs.existsSync(statePath + '.lock'), false);
    assert.deepEqual(fs.readdirSync(dir).sort(), ['state.json', 'state.json.last-good']);
    assert.ok(fs.statSync(statePath).size < 512);
  } finally { cleanDirectory(dir); }
});
test('two independent Node worker processes reserve disjoint description ranges', async () => {
  const dir = tempDirectory(), statePath = path.join(dir, 'state.json');
  try {
    const code = `const fs=require('fs'),c=require(process.argv[1]);(async()=>{const x=c.createComposer({namespace:43,statePath:process.argv[2]}),a=[];for(let i=0;i<600;i++)a.push(await x.nextDescription());fs.writeFileSync(process.argv[3],JSON.stringify(a));})().catch(e=>{console.error(e.message);process.exitCode=1});`;
    const files = [path.join(dir, 'a.json'), path.join(dir, 'b.json')];
    await Promise.all(files.map(output => new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['-e', code, path.join(__dirname, 'descricaoComposer.js'), statePath, output], { windowsHide: true });
      let error = ''; child.stderr.on('data', data => error += data); child.on('error', reject);
      child.on('exit', status => status === 0 ? resolve() : reject(Error(error || 'child_failed')));
    })));
    const values = files.flatMap(file => JSON.parse(fs.readFileSync(file, 'utf8')));
    assert.equal(values.length, 1200); assert.equal(new Set(values).size, 1200);
  } finally { cleanDirectory(dir); }
});
test('an orphan lock is reclaimed, while corrupt state cannot silently reset the sequence', async () => {
  const dir = tempDirectory(), statePath = path.join(dir, 'state.json');
  try {
    fs.writeFileSync(statePath + '.lock', JSON.stringify({ pid: 2147483647 }));
    const old = new Date(Date.now() - 20000); fs.utimesSync(statePath + '.lock', old, old);
    inspectDescription(await composer.createComposer({ namespace: 44, statePath }).nextDescription());
    fs.writeFileSync(statePath, '{broken'); fs.writeFileSync(statePath + '.last-good', '{broken');
    await assert.rejects(composer.createComposer({ namespace: 44, statePath }).nextDescription(), /description_state_corrupt_or_changed/);
    assert.equal(fs.existsSync(statePath + '.lock'), false);
  } finally { cleanDirectory(dir); }
});
test('the seven current servers have distinct namespaces and cannot share reserved description IDs', async () => {
  const ids = ['ae266324-dcea-40c2-9dcf-e471324fe998', '98cd255c-eb05-462f-9674-396943a1bb73', 'c1dea1b0-ed42-4f4b-bda4-9bea344d08a0',
    'd155439e-0b00-45ea-9bc3-7d6bd293fdf1', '6df84b1e-e8a6-4625-b4e2-1d9027b142ae', 'aba80611-8b8a-46ed-a852-f5f0d573c03b', '2ee78016-7e79-437d-b72e-f396cc7bd1c6'];
  const spaces = ids.map(composer.namespaceForHost);
  assert.equal(new Set(spaces).size, ids.length);
  assert.equal(spaces.includes(composer.PREVIEW_NAMESPACE), false);
  const rows = await Promise.all(spaces.map(async slot => {
    const stream = memoryComposer(slot), texts = [];
    for (let i = 0; i < 250; i++) texts.push(await stream.nextDescription());
    return texts;
  }));
  assert.equal(new Set(rows.flat()).size, 1750);
});
test('the cleaned title file preserves all 3285 positions, singular/plural, vocabulary and original multiplicity', () => {
  const original = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'dados', 'titulos.json'), 'utf8'));
  const clean = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'dados', 'tituloscampeoes.json'), 'utf8'));
  assert.equal(original.length, 3285); assert.equal(clean.length, original.length);
  clean.forEach((value, index) => assert.equal(value, original[index].replace(/,/g, ' ').replace(/\s+/gu, ' ').trim()));
});
function fieldFunctions(context) {
  const a = source.indexOf('async function preencherTitulo('), b = source.indexOf('// Preenche Preço', a);
  const c = source.indexOf('async function preencherDescricaoItem('), d = source.indexOf('function _normCategory(', c);
  assert.ok(a > 0 && b > a && c > 0 && d > c);
  return vm.runInNewContext(source.slice(a, b) + source.slice(c, d) + ';({preencherTitulo,preencherDescricaoItem})', context);
}
test('actual field verification rejects truncated titles and descriptions', async () => {
  const handle = { click: async () => {} }, calls = [];
  const fields = fieldFunctions({ descricaoComposer: { nextDescription: async () => 'Descrição completa', FILE: composer.FILE },
    findInputByLabel: async () => handle, findTextareaByLabel: async () => handle,
    robeNavigationFlow: { typeText: async (_page, _el, text) => calls.push(text) }, sleep: async () => {}, jitter: () => 0 });
  const page = { evaluate: async () => 'Texto cortado', keyboard: { down: async () => {}, up: async () => {}, press: async () => {} } };
  await assert.rejects(fields.preencherTitulo(page, 'Título completo'), /value diferente/);
  assert.equal((await fields.preencherDescricaoItem(page)).ok, false);
  assert.deepEqual(calls, ['Título completo', 'Descrição completa']);
});
test('the production shuffled composer always fills descriptions, including when an old saved flag is false', async () => {
  const a = source.indexOf('    const photoSize = ', source.indexOf('async function startRobe(')), b = source.indexOf('    // LOCALIZAÇÃO', a);
  assert.ok(a > 0 && b > a);
  const orders = new Set();
  for (const random of [0, .2, .6, .9999]) {
    const calls = [], rows = [];
    const context = { fotoUploaded: false, fotoNome: 'test.png', fotoPath: 'test.png', page: {}, composePlan: null, nome: 'test', attId: 'test', postingSize: 'M', pick: { usedScope: 'm' },
      pickRandomItemTitulo: () => 'Título Selecionado', robeNavigationFlow: require('./robeNavigationFlow').createNavigationFlow({ random: () => random }),
      findFileInputEverywhere: async () => ({ uploadFile: async () => calls.push('photos') }), waitBeforeComposeAction: async () => {}, sleep: async () => {}, jitter: () => 0,
      preencherTitulo: async (_page, value) => { assert.equal(value, 'Título Selecionado'); calls.push('title'); }, preencherPreco: async () => calls.push('price'),
      selecionarCategoriaMoveis: async () => { calls.push('category'); return { value: 'Móveis' }; }, selecionarCondicaoNovo: async () => { calls.push('condition'); return { value: 'Novo' }; },
      _assertCategoriaApplied: async () => true, serverConfig: { readServerConfigEffective: () => ({ robe: { useItemDescriptionInAds: false } }) },
      preencherDescricaoItem: async () => { calls.push('description'); return { ok: true, len: 400, catalog: composer.FILE }; },
      stepLog: { appendJSONL: (_name, _kind, row) => rows.push(row) }, require: name => {
        if (name === './photoUpload') return { watchPhotoUpload: () => ({ wait: async () => ({ ok: true }), cancel() {} }) };
        if (name === './robeCategory') return { conditionApplied: async () => true }; throw Error(name);
      } };
    await vm.runInNewContext('(async()=>{' + source.slice(a, b) + '})()', context);
    const order = [...rows.find(row => row.step === 'compose_field_order').order];
    assert.deepEqual(calls, order); assert.equal(calls.filter(field => field === 'description').length, 1);
    assert.equal(rows.some(row => row.step === 'description_skipped'), false); orders.add(order.join(','));
  }
  assert.ok(orders.size > 1);
});
test('new titles are selectable and default, descriptions are mandatory, old packs remain available', () => {
  const config = require('./serverConfig');
  assert.equal(config.ITEM_TITLES_PACK_DEFAULT, 'tituloscampeoes');
  for (const name of ['tituloscampeoes', 'titulos', 'titulosBR', 'titulospadraobr']) assert.ok(config.ITEM_TITLES_PACKS[name]);
  assert.equal(config.buildNormalizedConfig({ robe: { useItemDescriptionInAds: false } }).robe.useItemDescriptionInAds, true);
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  assert.match(html, /option value="tituloscampeoes"/); assert.match(html, /id="srvUseItemDescriptionInAds" disabled/);
});
test('isolated Chrome receives complete dynamically composed description and title through the actual shared typing function', { timeout: 180000 }, async () => {
  const browser = await require('puppeteer').launch({ headless: true, args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage();
    await page.setContent('<label>Título<input aria-label="Título" value="Anterior"></label><label>Descrição<textarea aria-label="Descrição">Anterior</textarea></label>');
    await page.evaluate(() => { window.typed = []; document.querySelector('textarea').addEventListener('input', e => window.typed.push(e.target.value)); });
    const text = await memoryComposer().nextDescription(), title = 'Título Campeão Sem Vírgulas';
    const fields = fieldFunctions({ descricaoComposer: { nextDescription: async () => text, FILE: composer.FILE },
      findInputByLabel: async () => page.$('input'), findTextareaByLabel: async () => page.$('textarea'),
      robeNavigationFlow: require('./robeNavigationFlow'), sleep: async () => {}, jitter: () => 0 });
    await fields.preencherTitulo(page, title);
    assert.equal((await fields.preencherDescricaoItem(page)).ok, true);
    assert.equal(await page.$eval('input', e => e.value), title); assert.equal(await page.$eval('textarea', e => e.value), text);
    const typed = await page.evaluate(() => window.typed);
    assert.ok(typed.length >= Array.from(text).length); assert.ok(typed.includes(text.slice(0, 10)));
  } finally { await browser.close(); }
});
module.exports = { inspectDescription };
