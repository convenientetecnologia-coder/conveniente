'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const puppeteer = require('puppeteer');
const details = require('./robeFormDetails');

function productionWait() {
  const filename = path.join(__dirname, 'robe.js'), source = fs.readFileSync(filename, 'utf8');
  const start = source.indexOf('async function waitBeforeComposeAction('), end = source.indexOf('// PATCH MILITAR', start);
  assert.ok(start > 0 && end > start);
  return vm.runInNewContext(source.slice(start, end) + ';waitBeforeComposeAction', {
    require: createRequire(filename), stepLog: { appendJSONL() {} }, sleep: async () => {},
    Date, Math
  });
}
test('the actual first description phase opens details before waiting for field readiness', { timeout: 90000 }, async () => {
  const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage();
    await page.setContent(`<form><label>Título<input aria-label="Título"></label><button type="button" aria-expanded="false" onclick="window.clicks=(window.clicks||0)+1;this.setAttribute('aria-expanded','true');document.querySelector('#details').hidden=false">Mais detalhes</button><section id="details" hidden><label>Descrição<textarea aria-label="Descrição"></textarea></label></section></form>`);
    browser.__ctIsolatedFlow = { deadlineAt: Date.now() + 60000, proxyRequired: false };
    await productionWait()(null, 'before_description', { page, nome: 'test', attId: 'test' });
    assert.equal(await page.evaluate(() => window.clicks), 1);
    assert.equal(await page.$eval('#details', element => element.hidden), false);
  } finally { await browser.close(); }
});

async function fixture(html, action) {
  const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage(); await page.setContent(html);
    return await action(page, browser);
  } finally { await browser.close(); }
}
const title = '<label>Título<input aria-label="Título"></label>';

for (const field of ['Descrição', 'Localização']) {
  const input = field === 'Descrição' ? '<textarea aria-label="Descrição"></textarea>' : '<input aria-label="Localização">';
  test(field + ' already visible never clicks details or advances', () => fixture(`<form>${title}<label>${field}${input}</label><button type="button" aria-expanded="false" onclick="window.wrong=true">Mais detalhes</button><button type="button" onclick="window.wrong=true">Avançar</button></form>`, async page => {
    const result = await details.ensureField(page, field, { timeoutMs: 3000, allowNext: field === 'Localização' });
    assert.equal(result.expandClicks, 0); assert.equal(result.nextClicks, 0);
    assert.equal(await page.evaluate(() => !!window.wrong), false);
  }));
  test(field + ' behind delayed details is opened exactly once', () => fixture(`<form>${title}<button type="button" aria-expanded="false" onclick="window.clicks=(window.clicks||0)+1;this.setAttribute('aria-expanded','true');setTimeout(()=>document.querySelector('#more').hidden=false,850)">Mais detalhes</button><section id="more" hidden><label>${field}${input}</label></section><button type="button" onclick="window.wrong=true">Avançar</button></form>`, async page => {
    const result = await details.ensureField(page, field, { timeoutMs: 20000, allowNext: field === 'Localização' });
    assert.equal(result.expandClicks, 1); assert.equal(result.nextClicks, 0);
    assert.equal(await page.evaluate(() => window.clicks), 1);
    assert.equal(await page.evaluate(() => !!window.wrong), false);
  }));
}
test('description with details already expanded waits for the field without collapsing the section', () => fixture(`<form>${title}<button type="button" aria-expanded="true" onclick="window.wrong=true">Mais detalhes</button><div id="later"></div><script>setTimeout(()=>document.querySelector('#later').innerHTML='<textarea aria-label="Descrição"></textarea>',700)</script></form>`, async page => {
  const result = await details.ensureField(page, 'Descrição', { timeoutMs: 4000 });
  assert.equal(result.expandClicks, 0); assert.equal(await page.evaluate(() => !!window.wrong), false);
}));
test('Ver mais without aria-expanded is clicked once and never toggled repeatedly while loading', () => fixture(`<form>${title}<div role="button" tabindex="0" onclick="window.clicks=(window.clicks||0)+1;setTimeout(()=>document.querySelector('#later').innerHTML='<textarea aria-label=Descrição></textarea>',850)"><span>Ver mais</span></div><div id="later"></div></form>`, async page => {
  const result = await details.ensureField(page, 'Descrição', { timeoutMs: 20000 });
  assert.equal(result.expandClicks, 1); assert.equal(await page.evaluate(() => window.clicks), 1);
}));
test('location on the next screen is reached before the actual location readiness gate', () => fixture(`<form>${title}<button type="button" onclick="window.nexts=(window.nexts||0)+1;document.querySelector('form').innerHTML='<label>Localização<input aria-label=Localização></label><button type=button onclick=window.published=true>Publicar</button>'">Avançar</button></form>`, async page => {
  await productionWait()(null, 'before_location', { page, nome: 'test', attId: 'test' });
  assert.equal(await page.evaluate(() => window.nexts), 1);
  assert.equal(await page.evaluate(() => !!window.published), false);
  assert.ok(await page.$('input[aria-label="Localização"]'));
}));
test('location behind details on the next screen expands the new section without publishing', () => fixture(`<form>${title}<button id="next" type="button">Avançar</button></form>`, async page => {
  await page.$eval('#next', element => element.addEventListener('click', () => {
    window.nexts = (window.nexts || 0) + 1;
    document.querySelector('form').innerHTML = '<button id="details" type="button" aria-expanded="false">Mais detalhes</button><section id="more" hidden><input aria-label="Localização"></section><button type="button" onclick="window.published=true">Publicar</button>';
    document.querySelector('#details').addEventListener('click', event => { window.expands = (window.expands || 0) + 1; event.target.setAttribute('aria-expanded', 'true'); document.querySelector('#more').hidden = false; });
  }));
  const result = await details.ensureField(page, 'Localização', { timeoutMs: 25000, allowNext: true });
  assert.equal(result.nextClicks, 1); assert.equal(result.expandClicks, 1);
  assert.equal(await page.evaluate(() => window.nexts), 1); assert.equal(await page.evaluate(() => window.expands), 1);
  assert.equal(await page.evaluate(() => !!window.published), false);
}));
test('location can pass two distinct steps, without re-clicking the same unchanged Next button', () => fixture(`<form>${title}<button id="next" type="button">Avançar</button></form>`, async page => {
  await page.$eval('#next', element => element.addEventListener('click', () => {
    window.nexts = 1;
    document.querySelector('form').innerHTML = '<h2>Detalhes do item</h2><input aria-label="Marca"><button id="second" type="button">Avançar</button>';
    document.querySelector('#second').addEventListener('click', () => { window.nexts++; document.querySelector('form').innerHTML = '<input aria-label="Localização">'; });
  }));
  const result = await details.ensureField(page, 'Localização', { timeoutMs: 25000, allowNext: true });
  assert.equal(result.nextClicks, 2); assert.equal(await page.evaluate(() => window.nexts), 2);
}));
test('description never advances, and an unrelated textarea is never accepted as the description', () => fixture(`<form>${title}<textarea aria-label="Mensagem"></textarea><button type="button" onclick="window.wrong=true">Avançar</button></form>`, async (page, browser) => {
  browser.__ctIsolatedFlow = { deadlineAt: Date.now() + 700, proxyRequired: false };
  await assert.rejects(details.ensureField(page, 'Descrição', { timeoutMs: 60000 }), error => {
    assert.ok(error.fieldEvidence.budgetMs <= 700); return /robe_optional_field_unavailable/.test(error.message);
  });
  assert.equal(await page.evaluate(() => !!window.wrong), false);
  await assert.rejects(details.ensureField(page, 'Descrição', { allowNext: true }), /robe_description_cannot_advance/);
}));
test('background and hidden duplicate controls are ignored in favor of the editor field', () => fixture(`<main><button type="button" onclick="window.wrong=true">Mais detalhes</button><textarea aria-label="Descrição" hidden></textarea></main><aside>${title}<label>Descrição<textarea aria-label="Descrição" id="correct"></textarea></label></aside>`, async page => {
  const handle = await details.findField(page, 'Descrição', { timeoutMs: 3000 });
  try { assert.equal(await handle.evaluate(element => element.id), 'correct'); } finally { await handle.dispose(); }
  assert.equal(await page.evaluate(() => !!window.wrong), false);
}));
test('an unhealthy proxy lease stops before any DOM interaction', async () => {
  let touched = false;
  const page = { browser: () => ({ __ctIsolatedFlow: { proxyRequired: true, rail: { isProxyArmed: false } } }), evaluate: () => { touched = true; } };
  await assert.rejects(details.ensureField(page, 'Descrição'), /interaction_without_healthy_proxy_turn/);
  assert.equal(touched, false);
});
test('mandatory pacing rejects a short deadline instead of skipping the wait', async () => {
  const filename = path.join(__dirname, 'robe.js'), source = fs.readFileSync(filename, 'utf8');
  const a = source.indexOf('async function waitBeforeComposeAction('), b = source.indexOf('// PATCH MILITAR', a);
  for (const remaining of [92000, 110000]) {
    const waits = [], rows = [];
    const fn = vm.runInNewContext(source.slice(a, b) + ';waitBeforeComposeAction', {
      require: name => name === './robeComposeReady' ? { ensure: async () => ({ ready: true }) }
        : name === './uiCadence' ? { wait: async (_page, ms) => waits.push(ms) } : createRequire(filename)(name),
      stepLog: { appendJSONL: (_name, _kind, row) => rows.push(row) }, sleep: async ms => waits.push(ms), Date, Math
    });
    const pending = fn({ enabled: true, slots: { before_price: 7000 }, startedAt: Date.now(), totalTargetMs: 30000 }, 'before_price', {
      page: { browser: () => ({ __ctIsolatedFlow: { deadlineAt: Date.now() + remaining } }) }, nome: 'test', attId: 'test'
    });
    if (remaining === 92000) {
      await assert.rejects(pending, /ui_cadence_budget_insufficient/);
      assert.deepEqual(waits, []);
      assert.ok(rows.some(row => row.step === 'compose_pacing_budget'));
    } else { await pending; assert.deepEqual(waits, [7000]); }
  }
});
test('all six shuffled fields, including description, can occupy every order position', async () => {
  let seed = 42;
  const random = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) / 4294967296; };
  const flow = require('./robeNavigationFlow').createNavigationFlow({ random });
  const positions = new Map(require('./robeNavigationFlow').FIELDS.map(field => [field, new Set()]));
  for (let i = 0; i < 500; i++) {
    const order = [];
    await flow.fillFields(Object.fromEntries([...positions.keys()].map(field => [field, async () => order.push(field)])));
    assert.equal(new Set(order).size, 6);
    order.forEach((field, index) => positions.get(field).add(index));
  }
  for (const [field, set] of positions) assert.equal(set.size, 6, field);
});

test('actual shuffled composer verifies the same selected description after category/condition changes', async () => {
  const source = fs.readFileSync(path.join(__dirname, 'robe.js'), 'utf8');
  const a = source.indexOf('    const photoSize = ', source.indexOf('async function startRobe(')), b = source.indexOf('    // LOCALIZAÇÃO', a);
  const calls = [], rows = [], expectedText = 'Descrição selecionada uma única vez';
  let fills = 0;
  const context = { batchPolicy:require('./robeBatchPolicy'), serverConfig:{readServerConfigEffective:()=>({robe:{}})}, fotoUploaded: false, fotoNome: 'test.png', fotoPath: 'test.png', page: {}, composePlan: null,
    nome: 'test', attId: 'test', postingSize: 'M', pick: { usedScope: 'm' }, pickRandomItemTitulo: () => 'Título selecionado',
    robeNavigationFlow: require('./robeNavigationFlow').createNavigationFlow({ random: () => .2 }),
    findFileInputEverywhere: async () => ({ uploadFile: async () => calls.push('photos') }),
    waitBeforeComposeAction: async () => {}, sleep: async () => {}, jitter: () => 0,
    preencherTitulo: async () => calls.push('title'), preencherPreco: async () => calls.push('price'),
    selecionarCategoriaMoveis: async () => { calls.push('category'); return { value: 'Móveis' }; },
    selecionarCondicaoNovo: async () => { calls.push('condition'); return { value: 'Novo' }; },
    preencherDescricaoItem: async (_page, expected) => {
      if (fills++) { assert.equal(expected, expectedText); calls.push('description_verify'); }
      else { assert.equal(expected, undefined); calls.push('description'); }
      return { ok: true, len: expectedText.length, value: expectedText, typed: false };
    }, _assertCategoriaApplied: async () => true,
    stepLog: { appendJSONL: (_name, _flow, row) => rows.push(row) },
    require: name => {
      if (name === './photoUpload') return { watchPhotoUpload: () => ({ wait: async () => ({ ok: true }), cancel() {} }) };
      if (name === './robePhotoProcessor') return { withPreparedPhoto: async (file, action) => action({ absPath: file }) };
      if (name === './uiCadence') return { pause: async () => {} };
      if (name === './robeCategory') return { conditionApplied: async () => true }; throw Error(name);
    } };
  await vm.runInNewContext('(async()=>{' + source.slice(a, b) + '})()', context);
  assert.deepEqual(calls.slice(0, 6), [...rows.find(row => row.step === 'compose_field_order').order]);
  assert.equal(calls.at(-1), 'description_verify');
  assert.equal(fills, 2); assert.ok(rows.some(row => row.step === 'description_revalidated' && !row.repaired));
});

test('480 characters at the actual maximum typing delay survive beyond the 18-second readiness timer; repair reuses the same text', { timeout: 360000 }, () => fixture(`<form>${title}<button type="button" aria-expanded="false" onclick="this.setAttribute('aria-expanded','true');document.querySelector('#more').hidden=false">Mais detalhes</button><section id="more" hidden><textarea aria-label="Descrição"></textarea></section></form>`, async page => {
  const source = fs.readFileSync(path.join(__dirname, 'robe.js'), 'utf8');
  const a = source.indexOf('async function preencherDescricaoItem('), b = source.indexOf('function _normCategory(', a);
  const value = 'A'.repeat(480), slow = require('./robeNavigationFlow').createNavigationFlow({ random: () => .9999999 });
  let generated = 0, typingCalls = 0;
  const run = vm.runInNewContext(source.slice(a, b) + ';preencherDescricaoItem', {
    descricaoComposer: { nextDescription: async () => { generated++; return value; }, FILE: 'descricoespadraobr.json' },
    findTextareaByLabel: (target, field, timeoutMs) => details.findField(target, field, { timeoutMs }),
    robeNavigationFlow: { typeText: async (target, handle, text) => {
      typingCalls++;
      if (typingCalls === 1) return slow.typeText(target, handle, text);
      return handle.type(text);
    } }, sleep: async () => {}, jitter: () => 0,
    require: name => name === './uiCadence' ? { pause: async () => {} } : createRequire(path.join(__dirname, 'robe.js'))(name)
  });
  const started = Date.now(), result = await run(page);
  const elapsed = Date.now() - started;
  assert.equal(result.ok, true); assert.equal(result.len, 480); assert.ok(elapsed >= 124800, String(elapsed));
  assert.equal(await page.$eval('textarea', element => element.value), value);
  const unchanged = await run(page, result.value);
  assert.equal(unchanged.typed, false); assert.equal(typingCalls, 1);
  await page.$eval('textarea', element => { element.value = ''; });
  const repaired = await run(page, result.value);
  assert.equal(repaired.ok, true); assert.equal(repaired.typed, true);
  assert.equal(await page.$eval('textarea', element => element.value), value);
  assert.equal(generated, 1); assert.equal(typingCalls, 2);
}));
