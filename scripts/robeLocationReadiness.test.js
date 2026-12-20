'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const {replaceQuery, assertQuery, selectSuggestion, waitSelection, probe} = require('./robeLocationReadiness');

test('one ArrowDown and Enter accept the official location even when it differs from the mapped search', async () => {
  const browser = await require('puppeteer').launch({ headless: true, args: ['--no-sandbox', '--disable-background-networking'] });
  try {
    const page = await browser.newPage();
    const query = 'florianopolis, sc', chosen = 'Florianópolis, Centro';
    await page.setContent('<input role="combobox" aria-label="Localização" aria-controls="places" aria-expanded="true">' +
      '<div id="places" role="listbox"><div id="first" role="option"><div role="option">Florianópolis, Centro</div></div>' +
      '<div role="option">Outra sugestão</div></div><button disabled>Avançar</button>');
    await page.evaluate(({ query, chosen }) => {
      const input = document.querySelector('input');
      input.value = query;
      window.steps = [];
      input.addEventListener('keydown', event => {
        window.steps.push(event.key);
        if (event.key === 'ArrowDown') input.setAttribute('aria-activedescendant', 'first');
        if (event.key === 'Enter' && input.getAttribute('aria-activedescendant') === 'first') {
          input.value = chosen;
          input.setAttribute('aria-expanded', 'false');
          document.querySelector('#places').hidden = true;
          document.querySelector('button').disabled = false;
        }
      });
      input.focus();
    }, { query, chosen });
    const input = await page.$('input');
    assert.deepEqual(await selectSuggestion(page, input, query), { ok: true, method: 'keyboard' });
    assert.deepEqual(await waitSelection(page, { timeoutMs: 5000 }), { ok: true, value: chosen });
    assert.deepEqual(await page.evaluate(() => window.steps), ['ArrowDown', 'Enter']);
    await input.dispose();
  } finally { await browser.close(); }
});

test('does not press Enter if ArrowDown moves to another field or menu', async () => {
  const browser = await require('puppeteer').launch({ headless: true, args: ['--no-sandbox', '--disable-background-networking'] });
  try {
    const page = await browser.newPage();
    await page.setContent('<input role="combobox" aria-label="Localização" aria-controls="places" aria-expanded="true" value="consulta">' +
      '<div id="places" role="listbox"><div role="option">Resultado</div></div>' +
      '<div role="listbox"><div id="outside" role="option">Outro menu</div></div>');
    await page.evaluate(() => {
      const input = document.querySelector('input');
      input.focus();
      window.keys = [];
      input.addEventListener('keydown', event => {
        window.keys.push(event.key);
        if (event.key === 'ArrowDown') input.setAttribute('aria-activedescendant', 'outside');
      });
    });
    const input = await page.$('input');
    assert.deepEqual(await selectSuggestion(page, input, 'consulta'), { ok: false, reason: 'autocomplete_option_changed' });
    assert.deepEqual(await page.evaluate(() => window.keys), ['ArrowDown']);
    await input.dispose();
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
