'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const {replaceQuery, assertQuery, selectSuggestion, waitSelection, probe} = require('./robeLocationReadiness');

test('a nested duplicate is one suggestion while identical separate rows stay ambiguous', async () => {
  const browser = await require('puppeteer').launch({ headless: true, args: ['--no-sandbox', '--disable-background-networking'] });
  try {
    const page = await browser.newPage();
    const originalWait = page.waitForFunction.bind(page);
    page.waitForFunction = (fn, options, ...args) => originalWait(fn, { ...options, timeout: 1500, polling: 50 }, ...args);
    const query = 'jardim alice, inda';
    const option = '<div role="option">Jardim Alice, Indaiatuba<br>Jardim Alice, SP · 1.562 número</div>';
    const render = rows => page.setContent(`<input aria-label="Localização" role="combobox" aria-controls="places" aria-expanded="true" value="${query}"><div role="listbox" id="places" onclick="window.clicked=(window.clicked||0)+1">${rows}</div>`);
    await render(`<div role="option">${option}</div>`);
    let input = await page.$('input');
    assert.equal((await selectSuggestion(page, input, query, 'Indaiatuba')).ok, true);
    assert.equal(await page.evaluate(() => window.clicked), 1);
    await input.dispose();
    await render(option + option);
    await page.evaluate(() => { window.clicked = 0; });
    input = await page.$('input');
    assert.deepEqual(await selectSuggestion(page, input, query, 'Indaiatuba'), { ok: false, reason: 'autocomplete_no_matching_option' });
    assert.equal(await page.evaluate(() => window.clicked || 0), 0);
    await input.dispose();
  } finally { await browser.close(); }
});

test('keyboard commits only the verified highlighted row, with exact-row click if ArrowDown highlights another', async () => {
  const browser = await require('puppeteer').launch({ headless: true, args: ['--no-sandbox', '--disable-background-networking'] });
  try {
    const page = await browser.newPage();
    const query = 'Parque Alto Taquaral';
    for (const highlighted of ['correct', 'wrong']) {
      await page.setContent(`<input role="combobox" aria-label="Localização" aria-controls="places" aria-expanded="true" value="${query}">
        <div id="places" role="listbox"><div id="wrong" role="option">Jardim da Serra</div><div id="correct" role="option">Parque Alto Taquaral<br>Rua Sylvio Cotomacci · Parque Alto Taquaral, SP</div></div>`);
      await page.evaluate(id => {
        const input = document.querySelector('input');
        window.steps = [];
        input.addEventListener('keydown', event => {
          if (event.key === 'ArrowDown') { window.steps.push('down'); input.setAttribute('aria-activedescendant', id); }
          if (event.key === 'Enter') window.steps.push('enter:' + input.getAttribute('aria-activedescendant'));
        });
        for (const row of document.querySelectorAll('[role="option"]')) row.addEventListener('click', () => window.steps.push('click:' + row.id));
        input.focus();
      }, highlighted);
      const input = await page.$('input');
      const selected = await selectSuggestion(page, input, query, 'Campinas');
      assert.equal(selected.ok, true);
      assert.equal(selected.method, highlighted === 'correct' ? 'keyboard' : 'click');
      assert.deepEqual(await page.evaluate(() => window.steps), ['down', highlighted === 'correct' ? 'enter:correct' : 'click:correct']);
      await input.dispose();
    }
  } finally { await browser.close(); }
});

test('location replacement sends the new query without appending to a restored city', async () => {
  const browser = await require('puppeteer').launch({headless: true, args: ['--no-sandbox']});
  try {
    const page = await browser.newPage();
    await page.setContent('<input aria-label="Localização" value="Belém">');
    const input = await page.$('input');
    await input.evaluate(el => {
      el.addEventListener('input', () => {
        if (!el.value) el.value = 'Belém';
      });
    });

    await input.click({clickCount: 3});
    await page.keyboard.press('Backspace');
    await input.type('Paracuri PA');
    assert.notEqual(await input.evaluate(el => el.value), 'Paracuri PA');

    const query = 'Paracuri, Belém - PA';
    await input.evaluate(el => {
      window.locationTypedValues = [];
      el.addEventListener('input', () => window.locationTypedValues.push(el.value));
    });
    await replaceQuery(page, input, query);
    assert.equal(await input.evaluate(el => el.value), query);
    const typedValues = await page.evaluate(() => window.locationTypedValues);
    assert.equal(typedValues.length, Array.from(query).length);
    assert.equal(typedValues[0], 'P');
    assert.equal(typedValues.at(-1), query);
    await input.evaluate(el => { el.value = 'Belém' + el.value; });
    await assert.rejects(assertQuery(input, query), /robe_location_input_value_mismatch/);
  } finally { await browser.close(); }
});

test('loading does not invalidate a neighborhood, while a stable explicit rejection does', async () => {
  let time=0;
  const options={clock:()=>time,pause:async ms=>{time+=ms},timeoutMs:60000};
  const page={browser:()=>({}),evaluate:async()=>({valid:time>=30000,invalid:false})};
  assert.deepEqual(await waitSelection(page,options),{ok:true});
  assert.equal(time,30500);
  time=0;page.evaluate=async()=>({valid:false,invalid:false});
  assert.equal((await waitSelection(page,{...options,timeoutMs:4000})).rejected,false);
  time=0;page.evaluate=async()=>({valid:false,invalid:true});
  assert.deepEqual(await waitSelection(page,options),{ok:false,rejected:true});
  assert.equal(time,3000);
  page.browser=()=>({__ctRobeRail:{operationSnapshot:()=>({healthy:false})}});
  page.evaluate=async()=>{throw Error('must_not_read_without_chair')};
  await assert.rejects(waitSelection(page,options),/proxy_unhealthy/);
});

test('real DOM ignores hidden duplicates and waits for the visible form to validate', async () => {
  const browser=await require('puppeteer').launch({headless:true,args:['--no-sandbox']});
  try {
    const page=await browser.newPage();
    await page.setContent(`<div aria-hidden="true"><input aria-label="Localização" value="old"><button disabled>Avançar</button></div><label><input id="loc" aria-label="Localização" value="Espinheiros"></label><div id="busy" role="progressbar">Carregando</div><button id="next" disabled>Avançar</button>`);
    assert.equal((await page.evaluate(probe)).valid,false);
    await page.evaluate(()=>{document.querySelector('#busy').remove();document.querySelector('#next').disabled=false});
    assert.equal((await page.evaluate(probe)).valid,true);
    await page.$eval('#loc',e=>e.setAttribute('aria-invalid','true'));
    assert.equal((await page.evaluate(probe)).invalid,true);
    await page.$eval('#loc',e=>e.removeAttribute('aria-invalid'));
    await page.$eval('#next',e=>e.disabled=true);
    setTimeout(()=>page.$eval('#next',e=>e.disabled=false),1000);
    assert.equal((await waitSelection(page,{timeoutMs:5000})).ok,true);
  } finally {await browser.close()}
});
