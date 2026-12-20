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
  assert.ok(text.length >= 260 && text.length <= 460);
  assert.equal(text, text.replace(/\s+/gu, ' ').trim());
  const plain=text.normalize('NFD').replace(/[\u0300-\u036f]/g,'');
  const forbidden=/(?<!\p{L})(?:sofas?|geladeiras?|fog(?:ao|oes)|camas?|colch(?:ao|oes)|guarda[\s\p{Pd}]*roupas?|armarios?|mesas?|cadeiras?|racks?|estantes?|comodas?|freezers?|micro[\s\p{Pd}]*ondas|lavadoras?|maquinas?\s+de\s+lavar|televis(?:ao|oes)|poltronas?|fretes?|carretos?|mudancas?|transportes?|mantas?|cordas?|caminh(?:ao|oes)|furg(?:ao|oes)|utilitarios?)(?!\p{L})/iu;
  assert.equal(forbidden.test(plain),false);
  assert.equal(composer.FORBIDDEN.test(text),false);
  assert.notEqual(text, text.toUpperCase());
  const parts=Object.fromEntries(['A','B','C','D','E'].map(key=>{
    const found=matrix[key].filter(part=>text.includes(part));
    assert.equal(found.length,1,'exactly one complete '+key+' pillar');return[key,found[0]];
  }));
  const order=Object.keys(parts).sort((a,b)=>text.indexOf(parts[a])-text.indexOf(parts[b]));
  assert.equal(order.map(key=>parts[key]).join(' '),text,'only the five approved pillars');
  return {...parts,order:order.join(',')};
}

test('10000 institutional descriptions are unique, have all five pillars, no products, and all 120 orders', async () => {
  const stream = memoryComposer(), texts = new Set(), sets = Object.fromEntries(['A','B','C','D','E','order'].map(k=>[k,new Set()]));
  for (let i = 0; i < 10000; i++) {
    const text = await stream.nextDescription();
    assert.equal(texts.has(text), false); texts.add(text);
    const parts = inspectDescription(text);
    for (const key of Object.keys(sets)) sets[key].add(parts[key]);
  }
  assert.equal(texts.size, 10000);
  assert.deepEqual(Object.fromEntries(Object.entries(sets).map(([key, value]) => [key, value.size])),
    { A:30, B:30, C:25, D:25, E:30, order:120 });
  assert.ok(fs.statSync(composer.MATRIX_PATH).size < 20000, 'compact matrices, not a materialized pool');
});

test('the mandatory regex rejects every forbidden word including plurals, accents and hyphen variants',()=>{
  for(const word of ['sofá','SOFÁS','geladeiras','fogões','fogao','camas','colchões','guarda roupa','guarda-roupas','guarda–roupa',
    'armários','mesas','cadeiras','racks','estantes','cômodas','freezers','micro ondas','micro-ondas','lavadoras','máquina de lavar',
    'máquinas de lavar','televisões','poltronas','fretes','carreto','carretos','mudança','mudancas','transporte','mantas','cordas',
    'caminhões','furgões','utilitário','utilitarios']){
    assert.equal(composer.FORBIDDEN.test('Temos '+word+' disponíveis.'),true,word);
    const bad=structuredClone(matrix);bad.A[0]=bad.A[0].slice(0,-1)+' com '+word+'.';
    assert.throws(()=>composer.validateMatrices(bad),/description_matrix_invalid:A/,word);
  }
  assert.equal(composer.FORBIDDEN.test('Cômodos da casa, comércio e área de serviço.'),false);
});

test('each pillar is semantically complete and every possible combination fits the length bounds',()=>{
  composer.validateMatrices(matrix);
  const lists=['A','B','C','D','E'].map(k=>matrix[k]);
  assert.ok(4+lists.reduce((n,list)=>n+Math.min(...list.map(s=>s.length)),0)>=260);
  assert.ok(4+lists.reduce((n,list)=>n+Math.max(...list.map(s=>s.length)),0)<=460);
  for(const [key,needle] of [['A','garantia de funcionamento'],['B','estoque completo'],['C','seminovas'],['D','sala'],['E','chat']]){
    const bad=structuredClone(matrix);bad[key][0]=key==='D'?'Opções disponíveis.':bad[key][0].replace(needle,'outro texto');
    assert.throws(()=>composer.validateMatrices(bad),/description_pillar_missing:/,key);
  }
  const info=composer.catalogInfo();assert.equal(info.structures,120);assert.ok(Number(info.combinationsPerNamespace)>=7000000);
});

function tempDirectory() { return fs.mkdtempSync(path.join(os.tmpdir(), 'descricao-composer-test-')); }
function cleanDirectory(dir) { for (const name of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, name)); fs.rmdirSync(dir); }

test('a legacy catalog state is preserved and cannot block or reset the institutional sequence',async()=>{
  const dir=tempDirectory(),legacy=path.join(dir,'descricao_composer_state.json'),statePath=path.join(dir,path.basename(composer.STATE_PATH));
  try{
    assert.notEqual(legacy,statePath);
    const old=JSON.stringify({version:1,namespace:42,signature:'68f13fa1a88306717e03a630c19410f17839eace85e45b9131f912ebc8b9ace9',nextSequence:'256'});
    fs.writeFileSync(legacy,old);
    const a=await composer.createComposer({namespace:42,statePath}).nextDescription();inspectDescription(a);
    const b=await composer.createComposer({namespace:42,statePath}).nextDescription();inspectDescription(b);assert.notEqual(a,b);
    assert.equal(fs.readFileSync(legacy,'utf8'),old);
    await assert.rejects(composer.createComposer({namespace:42,statePath:legacy}).nextDescription(),/description_state_corrupt_or_changed/);
  }finally{cleanDirectory(dir)}
});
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
  context.require ||= name => name === './uiCadence' ? { pause: async () => {} } : require(name);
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
test('the production shuffled composer honors descriptions enabled, disabled, and default in every field order', async () => {
  const a = source.indexOf('    const photoSize = ', source.indexOf('async function startRobe(')), b = source.indexOf('    // LOCALIZAÇÃO', a);
  assert.ok(a > 0 && b > a);
  const orders = new Set();
  for (const enabled of [undefined, true, false]) for (const random of [0, .2, .6, .9999]) {
    const calls = [], rows = [];
    const context = { batchPolicy:require('./robeBatchPolicy'), serverConfig:{readServerConfigEffective:()=>({robe:{}})}, fotoUploaded: false, fotoNome: 'test.png', fotoPath: 'test.png', page: {}, composePlan: null, nome: 'test', attId: 'test', postingSize: 'M', pick: { usedScope: 'm' },
      pickRandomItemTitulo: () => 'Título Selecionado', robeNavigationFlow: require('./robeNavigationFlow').createNavigationFlow({ random: () => random }),
      findFileInputEverywhere: async () => ({ uploadFile: async () => calls.push('photos') }), waitBeforeComposeAction: async () => {}, sleep: async () => {}, jitter: () => 0,
      preencherTitulo: async (_page, value) => { assert.equal(value, 'Título Selecionado'); calls.push('title'); }, preencherPreco: async () => calls.push('price'),
      selecionarCategoriaMoveis: async () => { calls.push('category'); return { value: 'Móveis' }; }, selecionarCondicaoNovo: async () => { calls.push('condition'); return { value: 'Novo' }; },
      _assertCategoriaApplied: async () => true, serverConfig: { readServerConfigEffective: () => ({ robe: { useItemDescriptionInAds: enabled } }) },
      preencherDescricaoItem: async () => { calls.push('description'); return { ok: true, len: 400, catalog: composer.FILE }; },
      stepLog: { appendJSONL: (_name, _kind, row) => rows.push(row) }, require: name => {
        if (name === './uiCadence') return { pause: async () => {} };
        if (name === './photoUpload') return { watchPhotoUpload: () => ({ wait: async () => ({ ok: true }), cancel() {} }) };
        if (name === './robePhotoProcessor') return { withPreparedPhoto: async (source, use) => use({ absPath: source }) };
        if (name === './robeCategory') return { conditionApplied: async () => true }; throw Error(name);
      } };
    await vm.runInNewContext('(async()=>{' + source.slice(a, b) + '})()', context);
    const order = [...rows.find(row => row.step === 'compose_field_order').order];
    assert.deepEqual(calls, order.filter(field => enabled !== false || field !== 'description'));
    assert.equal(calls.filter(field => field === 'description').length, enabled === false ? 0 : 1);
    assert.equal(rows.some(row => row.step === 'description_skipped'), enabled === false); orders.add(order.join(','));
  }
  assert.ok(orders.size > 1);
});
test('description choice survives normalization and the panel can load and save both choices', () => {
  const config = require('./serverConfig');
  assert.equal(config.ITEM_TITLES_PACK_DEFAULT, 'tituloscampeoes');
  for (const name of ['tituloscampeoes', 'titulos', 'titulosBR', 'titulospadraobr']) assert.ok(config.ITEM_TITLES_PACKS[name]);
  for (const enabled of [undefined, true, false]) {
    assert.equal(config.buildNormalizedConfig({ robe: { useItemDescriptionInAds: enabled } }).robe.useItemDescriptionInAds, enabled !== false);
    assert.equal(config.validateServerConfigPayload({ robe: { useItemDescriptionInAds: enabled } }).ok, true);
  }
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  assert.match(html, /option value="tituloscampeoes"/);
  const select = html.match(/<select id="srvUseItemDescriptionInAds"[^>]*>[\s\S]*?<\/select>/)[0];
  assert.doesNotMatch(select, /disabled/); assert.match(select, /value="0"/); assert.match(select, /value="1"/);
  const hydrate = html.match(/if \(useItemDescriptionInAdsEl\) \{([\s\S]*?)\}/)[1];
  const save = html.match(/useItemDescriptionInAds: ([^\n]+),/)[1];
  for (const enabled of [true, false]) {
    const el = { value: '' };
    vm.runInNewContext(hydrate, { useItemDescriptionInAdsEl: el, robe: { useItemDescriptionInAds: enabled } });
    assert.equal(el.value, enabled ? '1' : '0');
    assert.equal(vm.runInNewContext(save, { useItemDescriptionInAdsEl: el }), enabled);
  }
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
