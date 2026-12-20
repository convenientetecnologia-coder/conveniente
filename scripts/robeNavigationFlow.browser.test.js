'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createNavigationFlow, FIELDS } = require('./robeNavigationFlow');

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/pkAAAAASUVORK5CYII=', 'base64');
async function startFixture() {
  const visits = [], resources = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/fixture.png') { resources.push('image'); res.setHeader('Content-Type', 'image/png'); res.end(png); return; }
    if (url.pathname === '/fixture.webm') { resources.push('media'); res.setHeader('Content-Type', 'video/webm'); res.end(Buffer.alloc(0)); return; }
    if (url.pathname === '/favicon.ico') { res.writeHead(204); res.end(); return; }
    visits.push(url.pathname);
    if (url.pathname === '/messages') res.setHeader('Set-Cookie', 'native_fixture=local; Path=/; HttpOnly');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(`<!doctype html><html><head><style>
      body {font:16px Arial;min-height:5000px;margin:0} nav {position:fixed;top:0;left:0;right:0;background:white;z-index:3;display:flex;gap:16px;padding:10px;flex-wrap:wrap}
      #search {position:fixed;top:80px;left:20px;width:300px;height:30px} #card {position:fixed;top:130px;left:20px}
      main {padding:220px 20px} input,textarea {display:block;width:320px;margin:10px;height:30px}
    </style></head><body>
      <nav><a href='/marketplace'>Marketplace</a><a href='/friends'>Amigos</a><a href='/reel'>Reels</a>
      <button onclick='window.seeMore=true'>Ver mais</button><a href='/marketplace/create'>+ Criar novo classificado</a>
      ${url.pathname === '/marketplace/create' ? "<a href='/marketplace/create/item'>Item para venda</a>" : ''}</nav>
      <input id='search' aria-label='Pesquisar no Marketplace' onkeydown="if(event.key==='Enter')location.href='/marketplace/search?query='+encodeURIComponent(this.value)">
      ${url.searchParams.has('missing') ? '' : "<a id='card' href='/marketplace/item/123456'>Sofá da fixture</a>"}
      <main><h1>Local development fixture: ${url.pathname}</h1><img src='/fixture.png'><video preload='metadata' src='/fixture.webm'></video>
      ${url.pathname === '/marketplace/create/item' ? `<input id='photos' type='file' accept='image/*'><input id='title'><input id='price'><input id='category'><input id='condition'><textarea id='description'></textarea><input id='location'><button id='publish' onclick='window.simulatedSubmit=true'>Publicar fixture</button>` : ''}
      <button onclick='window.forbiddenAction=true'>Adicionar amigo</button></main></body></html>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { server, baseUrl: 'http://127.0.0.1:' + server.address().port, visits, resources };
}

test('all ten navigation routes run in real Chrome on Aba 1; Aba 0/session and media remain intact', { timeout: 120000 }, async () => {
  const fixture = await startFixture();
  const browser = await require('puppeteer').launch({ headless: true, executablePath: require('./fileStore').findChromeStablePath(), args: ['--disable-background-networking'] });
  try {
    const main = (await browser.pages())[0], work = await browser.newPage(), pid = browser.process().pid;
    await work.setViewport({ width: 1280, height: 900 });
    await main.goto(fixture.baseUrl + '/messages');
    await main.evaluate(() => { window.virtusDocument = 'preserved'; });
    for (const [ticket, expected] of [[.01,1],[.2,2],[.4,3],[.55,4],[.65,5],[.75,6],[.83,7],[.89,8],[.94,9],[.98,10]]) {
      let time = 0, first = true;
      const flow = createNavigationFlow({ baseUrl: fixture.baseUrl, random: () => { if (first) { first = false; return ticket; } return .6; }, clock: () => time, sleep: async ms => { time += ms; } });
      const before = fixture.visits.length, result = await flow.prePublish(work);
      assert.deepEqual(result, { flow: expected, fallback: false });
      assert.equal(new URL(work.url()).pathname, '/marketplace/create/item');
      const visited = fixture.visits.slice(before);
      if (expected === 3) assert.ok(visited.includes('/marketplace/item/123456'));
      if (expected === 4) assert.ok(visited.includes('/marketplace/search'));
      if (expected === 5) assert.ok(visited.includes('/friends'));
      if (expected === 6) assert.ok(visited.includes('/reel'));
      if (expected === 9) assert.ok(visited.includes('/reels'));
      if (expected === 10) assert.equal(visited.filter(p=>p==='/marketplace/item/123456').length,2);
      assert.equal(await work.evaluate(() => !!window.forbiddenAction), false);
      assert.equal(browser.process().pid, pid);
      assert.equal((await browser.pages()).length, 2);
      assert.equal(await main.evaluate(() => window.virtusDocument), 'preserved');
      assert.equal(main.url(), fixture.baseUrl + '/messages');
      assert.ok((await work.cookies()).some(cookie => cookie.name === 'native_fixture'));
    }
    assert.ok(fixture.resources.includes('image'), 'native image requests reached server');
    assert.ok(fixture.resources.includes('media'), 'native media requests reached server');
    await work.close();
    assert.equal(main.isClosed(), false);
    assert.equal((await browser.pages()).length, 1);
  } finally { await browser.close(); await new Promise(resolve => fixture.server.close(resolve)); }
});

test('real Chrome types each character, shuffles fields and leaves Location/Publish last', { timeout: 60000 }, async () => {
  const fixture = await startFixture();
  const browser = await require('puppeteer').launch({ headless: true, executablePath: require('./fileStore').findChromeStablePath(), args: ['--disable-background-networking'] });
  const photo = path.join(os.tmpdir(), 'robe-navigation-fixture-' + process.pid + '-' + Date.now() + '.png');
  fs.writeFileSync(photo, png);
  try {
    const page = await browser.newPage();
    await page.goto(fixture.baseUrl + '/marketplace/create/item');
    const flow = createNavigationFlow({ random: () => .4 });
    const typed = { title: 'Sofá', price: '0', category: 'Móveis', condition: 'Novo', description: 'Foto própria' }, sequence = [];
    const actions = Object.fromEntries(FIELDS.map(field => [field, async () => {
      sequence.push(field);
      if (field === 'photos') { const input = await page.$('#photos'); try { await input.uploadFile(photo); } finally { await input.dispose(); } }
      else await flow.typeText(page, '#' + field, typed[field]);
    }]));
    await page.evaluate(() => { window.inputEvents = []; document.querySelector('#title').addEventListener('input', event => window.inputEvents.push(event.target.value)); });
    const order = await flow.fillFields(actions);
    assert.deepEqual(sequence, order);
    for (const [field, value] of Object.entries(typed)) assert.equal(await page.$eval('#' + field, el => el.value), value);
    assert.equal(await page.$eval('#photos', el => el.files.length), 1);
    assert.equal(await page.evaluate(() => !!window.simulatedSubmit), false);
    sequence.push('location'); await flow.typeText(page, '#location', 'Campinas');
    sequence.push('publish'); await page.click('#publish');
    assert.deepEqual(sequence.slice(-2), ['location', 'publish']);
    const values = await page.evaluate(() => window.inputEvents);
    assert.ok(values.includes('S') && values.includes('So') && values.includes('Sofá'));
    await page.evaluate(() => { document.querySelector('#title').addEventListener('input', () => document.querySelector('#price').focus(), { once: true }); });
    await assert.rejects(flow.typeText(page, '#title', 'Não terminar'), /navigation_input_focus_lost/);
  } finally {
    await browser.close(); await new Promise(resolve => fixture.server.close(resolve));
    fs.unlinkSync(photo);
  }
});

test('real Chrome handles a missing card with a warning and reaches the direct composer', { timeout: 30000 }, async () => {
  const fixture = await startFixture();
  const browser = await require('puppeteer').launch({ headless: true, executablePath: require('./fileStore').findChromeStablePath(), args: ['--disable-background-networking'] });
  try {
    const page = await browser.newPage(), events = [];
    const original = page.goto.bind(page);
    page.goto = (url, options) => original(url.endsWith('/marketplace') ? url + '?missing=1' : url, options);
    let first = true, time = 0;
    const flow = createNavigationFlow({ baseUrl: fixture.baseUrl, random: () => { if (first) { first = false; return .5; } return .5; }, clock: () => time, sleep: async ms => { time += ms; } });
    const result = await flow.prePublish(page, { onEvent: event => events.push(event) });
    assert.deepEqual(result, { flow: 3, fallback: true });
    assert.equal(new URL(page.url()).pathname, '/marketplace/create/item');
    assert.equal(events.filter(event => event.step === 'navigation_warning' && event.level === 'warn').length, 1);
  } finally { await browser.close(); await new Promise(resolve => fixture.server.close(resolve)); }
});

test('real Chrome runs the three confirmed-publication tails and renewal prelude without touching Aba 0', { timeout: 30000 }, async () => {
  const fixture = await startFixture();
  const browser = await require('puppeteer').launch({ headless: true, executablePath: require('./fileStore').findChromeStablePath(), args: ['--disable-background-networking'] });
  try {
    const main = (await browser.pages())[0], work = await browser.newPage();
    await main.goto(fixture.baseUrl + '/messages');
    await main.evaluate(() => { window.virtusDocument = 'preserved'; });
    for (const [random, choice] of [[0, 'A'], [.4, 'B'], [.9, 'C']]) {
      let time = 0;
      const flow = createNavigationFlow({ baseUrl: fixture.baseUrl, random: () => random, clock: () => time, sleep: async ms => { time += ms; } });
      await work.goto(fixture.baseUrl + '/marketplace/create/item');
      await work.click('#publish');
      const confirmed = await work.evaluate(() => window.simulatedSubmit === true);
      assert.deepEqual(await flow.postPublish(work, { confirmed }), { ok: true, choice });
      assert.equal((await browser.pages()).length, 2);
      assert.equal(await main.evaluate(() => window.virtusDocument), 'preserved');
      assert.equal(main.url(), fixture.baseUrl + '/messages');
    }
    let renewalTime=0;
    const flow = createNavigationFlow({ baseUrl: fixture.baseUrl, clock:()=>renewalTime, sleep:async ms=>{renewalTime+=ms;} });
    assert.equal((await flow.beforeRenewal(work)).ok, true);
    assert.ok(['/', '/marketplace'].includes(new URL(work.url()).pathname));
    await work.close();
    assert.equal(main.isClosed(), false);
    assert.equal((await browser.pages()).length, 1);
  } finally { await browser.close(); await new Promise(resolve => fixture.server.close(resolve)); }
});

test('real Chrome preserves the zero-price contract when the field formats its value, rejecting nonzero values', { timeout: 30000 }, async () => {
  const browser = await require('puppeteer').launch({ headless: true, executablePath: require('./fileStore').findChromeStablePath(), args: ['--disable-background-networking'] });
  try {
    const page = await browser.newPage(), flow = createNavigationFlow();
    const valueMatches = value => { const digits = String(value || '').replace(/\D/g, ''); return !!digits && !/[1-9]/.test(digits); };
    for (const formatted of ['0,00', 'R$ 0,00', '0.00', '1,00']) {
      await page.setContent('<input id="price" oninput="if(this.value===\'0\')this.value=window.formatted">');
      await page.evaluate(value => { window.formatted = value; }, formatted);
      if (formatted === '1,00') await assert.rejects(flow.typeText(page, '#price', '0', { valueMatches }), /navigation_input_value_unconfirmed/);
      else { assert.equal((await flow.typeText(page, '#price', '0', { valueMatches })).ok, true); assert.equal(await page.$eval('#price', el => el.value), formatted); }
    }
  } finally { await browser.close(); }
});
