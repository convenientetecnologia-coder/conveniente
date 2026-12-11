'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {read} = require('./robeFailureEvidence');

test('composer failure evidence records visible location controls without changing the page', async () => {
  const browser = await require('puppeteer').launch({headless: true, args: ['--no-sandbox']});
  try {
    const page = await browser.newPage();
    await page.setContent('<div style="display:none"><input aria-label="Localização" value="old"><div role="option">old</div></div><input aria-label="Localização" value="Anita Garibaldi, Joinville" aria-controls="loc-list" aria-expanded="true"><div id="loc-list" role="listbox"><div role="option">Joinville</div></div><button onclick="window.clicked=true" disabled>Publicar</button><input type="password" value="must-not-appear">');
    const before = await page.content();
    const result = await read(page);
    assert.equal(result.locationInputs.length, 1);
    assert.equal(result.locationInputs[0].value, 'Anita Garibaldi, Joinville');
    assert.deepEqual(result.options, ['Joinville']);
    assert.equal(result.controls[0].disabled, true);
    assert.equal(JSON.stringify(result).includes('must-not-appear'), false);
    assert.equal(await page.content(), before);
    assert.equal(await page.evaluate(() => !!window.clicked), false);
  } finally { await browser.close(); }
});

test('failure evidence refuses an unhealthy chair and bounds a hung read', async () => {
  let reads = 0;
  const page = {browser: () => ({__ctIsolatedFlow: {proxyRequired: true, rail: {isProxyArmed: false}}}), evaluate: async () => {reads++;}};
  await assert.rejects(read(page), /interaction_without_healthy_proxy_turn/);
  assert.equal(reads, 0);
  page.browser = () => ({});
  page.evaluate = () => new Promise(() => {});
  await assert.rejects(read(page, {timeoutMs: 20}), /robe_failure_capture_timeout/);
});
