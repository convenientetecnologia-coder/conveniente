'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), http = require('node:http'), fs = require('node:fs'), vm = require('node:vm');
const { createNavigationFlow } = require('./robeNavigationFlow');
test('Chrome DOM: four forms use the same work tab, follow Selling/Create/Item, and type the selected price', { timeout: 60000 }, async () => {
  const visits = [];
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
    visits.push(pathname);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(`<html><body style="font:18px Arial"><nav><a href="/marketplace/create">Criar novo classificado</a>
      ${pathname === '/marketplace/create' ? '<a href="/marketplace/create/item">Item para venda</a>' : ''}</nav>
      ${pathname === '/marketplace/create/item' ? '<input aria-label="Preço" value="999"><input type="file" accept="image/*"><input aria-label="Título"><textarea aria-label="Descrição"></textarea>' : ''}
      <script>window.inputs=[];document.querySelector('input[aria-label="Preço"]')?.addEventListener('input',e=>window.inputs.push(e.target.value))</script>
      </body></html>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await require('puppeteer').launch({ headless: true, args: ['--disable-background-networking', '--no-sandbox'] });
    const main = (await browser.pages())[0], work = await browser.newPage(), pid = browser.process().pid;
    const baseUrl = 'http://127.0.0.1:' + server.address().port;
    await main.setContent('<div id="virtus">Mensagens preservadas</div>');
    let clock = 0;
    const flow = createNavigationFlow({ baseUrl, random: () => .4, clock: () => clock, sleep: async ms => { clock += ms; } });
    const source = fs.readFileSync(require.resolve('./robe'), 'utf8');
    const a = source.indexOf('async function preencherPreco('), b = source.indexOf('async function preencherDescricaoItem(', a);
    const fill = vm.runInNewContext(source.slice(a, b) + '\npreencherPreco', {
      robeNavigationFlow: flow, findInputByLabel: page => page.$('input[aria-label="Preço"]'),
      require: name => { assert.equal(name, './uiCadence'); return { pause: async () => {} }; }
    });
    for (const price of [0, 20, 80, 120]) {
      await work.goto(baseUrl + '/marketplace/you/selling');
      const before = visits.length;
      const result = await flow.continueBatch(work);
      assert.equal(result.fallback, false);
      assert.deepEqual(visits.slice(before).filter(p => p !== '/favicon.ico'), ['/marketplace/create', '/marketplace/create/item']);
      await fill(work, price);
      assert.equal(await work.$eval('input[aria-label="Preço"]', el => el.value), String(price));
      const inputs = await work.evaluate(() => window.inputs);
      assert.equal(inputs.at(-1), String(price));
      assert.equal(browser.process().pid, pid); assert.equal((await browser.pages()).length, 2);
      assert.equal(await main.$eval('#virtus', el => el.textContent), 'Mensagens preservadas');
    }
  } finally {
    try { if (browser) await browser.close(); }
    finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  }
});
