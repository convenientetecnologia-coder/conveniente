'use strict';

const assert = require('node:assert/strict');
const { before, after, test } = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const puppeteer = require('puppeteer');
const { renewEngaged, listingKey, trimHistory, createHistoryStore } = require('./marketplaceRenewEngaged');
const { pruneZeroClicks } = require('./marketplacePruneZeroClicks');
const config = require('./serverConfig');
const DAY = 86_400_000;
const URL = 'https://web.facebook.com/marketplace/you/selling';
const now = Date.now();
const date = days => new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit' }).format(now - days * DAY);
const old = { id: 'old', title: 'Oferta antiga', date: date(8), clicks: 2 };
const label = item => `${item.title}, R$100, Em estoque, Anunciado em ${item.date}, Anunciado no Marketplace, ${item.clicks} cliques no classificado`;
let browser;
before(async () => {
  browser = await puppeteer.launch({ executablePath: require('./fileStore').findChromeStablePath(), headless: true,
    args: ['--disable-background-networking', '--no-proxy-server', '--host-resolver-rules=MAP *.facebook.com 127.0.0.1'] });
});
after(async () => { await browser?.close(); });

async function fixture(items, options, exercise) {
  const page = await browser.newPage();
  const events = [], entries = {};
  let offset = 0;
  const clock = () => Date.now() + offset;
  const historyStore = { read: async () => structuredClone(entries), write: async value => {
    for (const key of Object.keys(entries)) delete entries[key];
    Object.assign(entries, structuredClone(value));
  } };
  const body = `<!doctype html><html><meta charset="utf-8"><style>
    article { padding:20px;margin:12px;border:1px solid;height:80px; }
    [role=button],[role=menuitem] { width:max-content;padding:8px;cursor:pointer; }
    [role=menu] { position:fixed;left:40%;top:20%;background:white;z-index:10;padding:20px;border:1px solid; }
    [role=dialog] { position:fixed;inset:10%;z-index:9; }
  </style><main>${items.map(item => `<article id="${item.id}"><div aria-label="${label(item)}">${item.title}</div><div role="button" aria-expanded="false" aria-label="Mais opções para ${item.title}" onclick="if(event.isTrusted)menu('${item.id}',this)">Opções</div></article>`).join('')}</main><div id="overlay"></div><script>
  const items=${JSON.stringify(items)},options=${JSON.stringify(options)},events=[];
  const overlay=document.querySelector('#overlay');
  let current,control,renewed=false;
  function menu(id,button){
    current=items.find(item=>item.id===id);control=button;events.push('menu:'+id);control.setAttribute('aria-expanded','true');
    const disabled=renewed||options.disabled;
    overlay.innerHTML=(options.menuDialog?'<div role="dialog">':'')+'<div role="menu"><div role="menuitem">Editar classificado</div><div role="menuitem" '+(disabled?'aria-disabled="true"':'')+' onclick="if(event.isTrusted)renew()">'+(disabled?'Renovar ('+(options.days||7)+' dias)':'Renovar classificado')+'</div></div>'+(options.menuDialog?'</div>':'');
    if(options.confirmation)overlay.innerHTML='<div role="dialog">Confirme para continuar</div>';
    if(options.menuLoading){const menuHtml=overlay.innerHTML;overlay.innerHTML='<div role="dialog"></div>';setTimeout(()=>{overlay.innerHTML=menuHtml;},120);}
  }
  function renew(){
    events.push('renew:'+current.id);overlay.innerHTML='';control.setAttribute('aria-expanded','false');
    if(options.unconfirmed)return;
    renewed=true;
    if(!options.noNotice)document.body.insertAdjacentHTML('beforeend','<div role="status">Classificado renovado com sucesso</div>');
  }
  document.addEventListener('keydown',event=>{if(event.key==='Escape'){overlay.innerHTML='';if(control)control.setAttribute('aria-expanded','false');}});
  window.fixtureEvents=events;
  </script></html>`;
  try {
    await page.setRequestInterception(true);
    page.on('request', request => (request.isNavigationRequest() && request.url() === URL
      ? request.respond({ status: 200, contentType: 'text/html; charset=utf-8', body }) : request.abort()).catch(() => {}));
    await page.goto(URL, { waitUntil: 'domcontentloaded' });
    const shared = { account: 'test_account', accountManifest: { createdAt: now - 8 * DAY }, confirmed: true, random: () => 0, clock, wait: async ms => { offset += ms; await sleep(Math.min(ms, 30)); } };
    const run = overrides => renewEngaged(page, { account: 'test_account', ...shared, historyStore,
      onEvent: event => events.push(event), ...overrides });
    await exercise({ page, run, entries, events, clock, shared, actions: () => page.evaluate(() => window.fixtureEvents) });
  } finally { await page.close(); }
}

test('accounts younger than seven days never open a renewal menu', async () => {
  await fixture([old], {}, async ({ run, actions }) => {
    const result = await run({ accountManifest: { createdAt: now - 6 * DAY } });
    assert.equal(result.reason, 'account_younger_than_7_days');
    assert.equal(result.renewed, 0);
    assert.deepEqual(await actions(), []);
  });
});

test('post settings defaults, independent switches, zero chance and API validation', () => {
  const normalized = config.buildNormalizedConfig({ robe: {} });
  assert.deepEqual(normalized.robe.pruneZeroClicks, { enabled: true, chancePercent: 35, minItems: 1, maxItems: 2 });
  assert.deepEqual(normalized.robe.renewEngaged, { enabled: true, chancePercent: 35, minItems: 1, maxItems: 2 });
  const valid = config.validateServerConfigPayload({ robe: { pruneZeroClicks: { enabled: false, chancePercent: 0 }, renewEngaged: { minItems: 3, maxItems: 5 } } });
  assert.equal(valid.ok, true);
  assert.equal(valid.normalized.robe.pruneZeroClicks.enabled, false);
  assert.equal(valid.normalized.robe.pruneZeroClicks.chancePercent, 0);
  assert.equal(valid.normalized.robe.renewEngaged.minItems, 3);
  for (const patch of [{ chancePercent: 101 }, { chancePercent: -1 }, { enabled: 'true' }, { minItems: 1.5 }, { minItems: 5, maxItems: 2 }, null, []]) {
    assert.equal(config.validateServerConfigPayload({ robe: { renewEngaged: patch } }).ok, false, JSON.stringify(patch));
  }
});

test('history is account isolated, atomic and expires only inactive entries older than 50 days', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'renew-history-'));
  try {
    const record = { firstSeenAt: now - 60 * DAY, lastRenewedAt: now - 7 * DAY, renewCount: 6, nextEligibleAt: now };
    const clean = trimHistory({ active: record, stale: { ...record, lastRenewedAt: now - 51 * DAY } }, now);
    assert.deepEqual(Object.keys(clean), ['active']);
    const a = createHistoryStore('account_a', directory), b = createHistoryStore('account_b', directory);
    await a.write(clean); assert.deepEqual(await a.read(), clean); assert.deepEqual(await b.read(), {});
    await a.write({}); assert.deepEqual(await a.read(), {});
    assert.equal((await fs.readdir(directory)).some(file => file.endsWith('.tmp')), false);
    assert.throws(() => createHistoryStore('../escape', directory));
    assert.equal(listingKey('  Oferta  ANTIGA ', '2026-12-11'), listingKey('oferta antiga', '2026-12-11'));
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});

test('enabled renewal confirms a real pointer click and records its timing; platform disabled prevents another renewal', async () => {
  await fixture([old, { ...old, id: 'zero', title: 'Sem cliques', clicks: 0 }], {}, async ({ run, entries, events, actions }) => {
    assert.deepEqual(await run(), { renewed: 1, target: 1, reason: 'target_reached' });
    assert.deepEqual(await actions(), ['menu:old', 'renew:old']);
    const entry = Object.values(entries)[0];
    assert.equal(entry.renewCount, 1); assert.equal(entry.nextEligibleAt - entry.lastRenewedAt, 7 * DAY);
    assert.equal(events.find(event => event.step === 'renew_engaged_item_ok').proof, 'renewed_notice');
    assert.equal((await run()).renewed, 0);
    assert.deepEqual(await actions(), ['menu:old', 'renew:old', 'menu:old']);
  });
});

test('a recent card with clicks can renew when Facebook enables it despite an advisory local cooldown', async () => {
  const recent = { ...old, date: date(1) };
  await fixture([recent], {}, async ({ run, entries, actions }) => {
    const dateISO = require('./marketplaceSellerSession').parseListingLabel(label(recent), now).date;
    entries[listingKey(recent.title, dateISO)] = { firstSeenAt: now, lastRenewedAt: now, renewCount: 12, nextEligibleAt: now + 7 * DAY };
    assert.equal((await run()).renewed, 1);
    assert.equal(Object.values(entries)[0].renewCount, 13);
    assert.deepEqual(await actions(), ['menu:old', 'renew:old']);
  });
});

test('an empty dialog while the menu loads is awaited instead of aborting the session', async () => {
  await fixture([old], { menuLoading: true }, async ({ run, events }) => {
    assert.equal((await run()).renewed, 1);
    assert.equal(events.some(event => event.step === 'renew_engaged_item_ok'), true);
  });
});

test('disabled DOM option records remaining days and is checked again against the live platform', async () => {
  await fixture([old], { disabled: true, days: 3 }, async ({ run, entries, actions, clock }) => {
    assert.equal((await run()).renewed, 0);
    const entry = Object.values(entries)[0];
    assert.equal(entry.renewCount, 0);
    assert.ok(entry.nextEligibleAt > clock() + 2 * DAY);
    assert.ok(entry.nextEligibleAt <= clock() + 3 * DAY);
    assert.equal((await run()).renewed, 0);
    assert.deepEqual(await actions(), ['menu:old', 'menu:old']);
  });
});

test('without a notice, enabled to disabled transition confirms renewal', async () => {
  await fixture([old], { noNotice: true }, async ({ run, events }) => {
    assert.equal((await run()).renewed, 1);
    assert.equal(events.find(event => event.step === 'renew_engaged_item_ok').proof, 'renew_menu_cooldown');
  });
});

test('a menu wrapped in a dialog remains usable without accepting confirmation dialogs', async () => {
  await fixture([old], { menuDialog: true }, async ({ run, events }) => {
    assert.equal((await run()).renewed, 1);
    assert.equal(events.find(event => event.step === 'renew_engaged_item_ok').proof, 'renewed_notice');
  });
  await fixture([old], { confirmation: true }, async ({ run, actions }) => {
    const result = await run();
    assert.equal(result.reason, 'unexpected_confirmation');
    assert.equal(result.renewed, 0);
    assert.deepEqual(await actions(), ['menu:old']);
  });
});

test('uncertain submit never reports success and can retry in a later session only through a live enabled menu', async () => {
  await fixture([old], { unconfirmed: true }, async ({ run, entries, events, actions }) => {
    assert.equal((await run()).reason, 'renewal_unconfirmed');
    assert.equal(Object.values(entries)[0].renewCount, 0);
    assert.ok(Object.values(entries)[0].pendingAttemptAt);
    assert.equal(events.some(event => event.step === 'renew_engaged_item_ok'), false);
    assert.equal((await run()).renewed, 0);
    assert.equal((await actions()).filter(event => event.startsWith('renew:')).length, 2);
  });
});

test('disabled flag, zero chance and unconfirmed publication never click; past counters do not block an enabled menu', async () => {
  await fixture([old], {}, async ({ run, entries, actions }) => {
    for (const overrides of [{ config: { enabled: false } }, { config: { chancePercent: 0 } }, { confirmed: false }]) {
      assert.equal((await run(overrides)).skipped, true);
    }
    const dateISO = require('./marketplaceSellerSession').parseListingLabel(label(old), now).date;
    entries[listingKey(old.title, dateISO)] = { firstSeenAt: now, lastRenewedAt: 0, renewCount: 6, nextEligibleAt: 0 };
    assert.equal((await run()).renewed, 1);
    assert.equal(Object.values(entries)[0].renewCount, 7);
    assert.deepEqual(await actions(), ['menu:old', 'renew:old']);
  });
});

test('prune and renewal share one absolute deadline and do not multiply the ten-minute budget', async () => {
  await fixture([old], {}, async ({ page, run, shared, clock, events, actions }) => {
    const deadlineAt = clock() + 1000;
    assert.equal((await run({ deadlineAt })).reason, 'insufficient_item_budget');
    const deleted = await pruneZeroClicks(page, { ...shared, deadlineAt });
    assert.equal(deleted.reason, 'insufficient_item_budget');
    assert.equal(deleted.deleted, 0);
    assert.equal(events.some(event => event.step === 'renew_engaged_item_ok'), false);
    assert.deepEqual(await actions(), []);
  });
});

test('history errors and cancellation fail closed without touching a listing', async () => {
  await fixture([old], {}, async ({ run, actions }) => {
    const error = await run({ historyStore: { read: async () => { throw new Error('damaged history'); } } });
    assert.equal(error.renewed, 0);
    assert.equal((await run({ signal: AbortSignal.abort() })).reason, 'busy_or_canceled');
    assert.deepEqual(await actions(), []);
  });
});

test('actual Robe configuration UI hydrates and saves both independent controls', async () => {
  const page = await browser.newPage();
  const html = await fs.readFile(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const saved = [];
  let effective = config.buildNormalizedConfig({});
  try {
    await page.setRequestInterception(true);
    page.on('request', request => {
      const url = new global.URL(request.url());
      let response = { ok: true, perfis: [], cities: [], items: [] };
      if (url.pathname === '/api/server-config') {
        if (request.method() === 'POST') {
          const payload = JSON.parse(request.postData()); saved.push(payload);
          effective = config.buildNormalizedConfig({ ...effective, robe: { ...effective.robe, ...payload.robe } });
        }
        response = { ok: true, config: effective, meta: { persisted: true,
          itemTitlesPacks: config.listItemTitlesPacks('br') } };
      }
      const operation = request.isNavigationRequest() ? request.respond({ status: 200, contentType: 'text/html; charset=utf-8', body: html })
        : request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(response) });
      operation.catch(() => {});
    });
    await page.goto('http://catalog-ui.test/', { waitUntil: 'domcontentloaded' });
    await page.evaluate(() => showServerConfigModal());
    await page.waitForFunction(() => document.querySelector('#srvPruneChance')?.value === '35');
    await page.click('[data-srv-cfg-tab="robe"]');
    const defaults = await page.$eval('#srvPruneMin', element => element.value);
    assert.equal(defaults, '1');
    await page.evaluate(() => {
      document.querySelector('#srvPruneEnabled').value = '0';
      document.querySelector('#srvPruneChance').value = '0';
      document.querySelector('#srvPruneMin').value = '3';
      document.querySelector('#srvPruneMax').value = '7';
      document.querySelector('#srvEngagedEnabled').value = '1';
      document.querySelector('#srvEngagedChance').value = '100';
      document.querySelector('#srvEngagedMin').value = '2';
      document.querySelector('#srvEngagedMax').value = '4';
    });
    await page.click('#srvCfgSave');
    const dialog = await page.waitForSelector('#srvApplyNo', { timeout: 1500 }).catch(() => null);
    if (dialog) await dialog.click();
    await page.waitForFunction(() => document.querySelector('#srvCfgSave')?.disabled === false);
    assert.equal(saved.length, 1);
    assert.deepEqual(saved[0].robe.pruneZeroClicks, { enabled: false, chancePercent: 0, minItems: 3, maxItems: 7 });
    assert.deepEqual(saved[0].robe.renewEngaged, { enabled: true, chancePercent: 100, minItems: 2, maxItems: 4 });
  } finally { await page.close(); }
});
