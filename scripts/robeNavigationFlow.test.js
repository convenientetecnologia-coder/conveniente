'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createNavigationFlow, FIELDS } = require('./robeNavigationFlow');

function fixture(random = () => 0) {
  let time = 0;
  const moves = [], navigations = [], pauses = [], events = [];
  const page = {
    browser: () => null, isClosed: () => false,
    mouse: { wheel: async row => moves.push(row.deltaY) },
    goto: async url => navigations.push(new URL(url).pathname),
    waitForFunction: async () => true,
    evaluateHandle: async () => ({ asElement: () => null, dispose: async () => {} })
  };
  const flow = createNavigationFlow({ random, clock: () => time, sleep: async ms => { time += ms; pauses.push(ms); } });
  return { flow, page, moves, navigations, pauses, events, onEvent: row => events.push(row), time: () => time, advance: ms => { time += ms; } };
}

test('a slow route continues beyond the old timeout and finishes before the eight-minute stage limit', async () => {
  const f = fixture();
  f.page.goto = async () => f.advance(75000);
  f.page.waitForFunction = async () => f.advance(75000);
  const result = await f.flow.runStandaloneRoute(f.page, { light: true });
  assert.equal(result.ok,true);
  assert.ok(result.elapsedMs > 120000 && result.elapsedMs < 480000);
  assert.equal(result.posted,false);
});

test('the 100 weighted tickets preserve the ten published route weights', () => {
  const counts = Array(10).fill(0);
  for (let ticket = 0; ticket < 100; ticket++) counts[createNavigationFlow({ random: () => ticket / 100 }).chooseFlow() - 1]++;
  assert.deepEqual(counts, [18, 18, 15, 12, 8, 10, 5, 6, 4, 4]);
});

test('waitRandom covers both interval endpoints and rejects invalid ranges', async () => {
  const low = fixture(), high = fixture(() => 0.999999);
  assert.equal(await low.flow.waitRandom(45, 140), 45);
  assert.equal(await high.flow.waitRandom(45, 140), 140);
  await assert.rejects(low.flow.waitRandom(20, 10), /invalid_navigation_interval/);
});

test('scroll uses 1-4 gradual gestures and 15-90s reading stops', async () => {
  const low = fixture(), high = fixture(() => 0.999999);
  await low.flow.scrollPage(low.page);
  await high.flow.scrollPage(high.page);
  assert.equal(low.moves.reduce((a,b)=>a+b,0),-90);
  assert.equal(high.moves.length,24);
  for(let i=0;i<24;i+=6)assert.equal(high.moves.slice(i,i+6).reduce((a,b)=>a+b,0),620);
  assert.equal(high.time(),3*90000+4*5*180);
});

test('the upward direction is selected by exactly 30 of 100 tickets', async () => {
  let up = 0;
  for (let ticket = 0; ticket < 100; ticket++) {
    const f = fixture(() => ticket / 100);
    await f.flow.scrollPage(f.page, { count: 1 });
    const delta=f.moves.reduce((a,b)=>a+b,0);if(delta<0)up++;
    assert.ok(delta<0?delta>=-220&&delta<=-90:delta>=180&&delta<=620);
  }
  assert.equal(up, 30);
});

test('a missing menu gets its 30-second search budget, paced page views and one bounded fallback', async () => {
  const f = fixture(() => 0.3);
  const result = await f.flow.prePublish(f.page, { onEvent: f.onEvent });
  assert.deepEqual(result, { flow: 2, fallback: true });
  assert.equal(f.navigations.at(-1), '/marketplace/create/item');
  assert.equal(f.events.filter(row => row.step === 'navigation_warning').length, 1);
  assert.ok(f.time() >= 60000 && f.time() < 480000);
});

test('two late controls get independent deadlines and do not cause a duplicate navigation', async () => {
  const f = fixture(() => 0.3), clicks = [];
  const since = new Map();
  f.page.evaluateHandle = async (_, { paths: [target] }) => {
    if (!since.has(target)) since.set(target, f.time());
    const present = f.time() - since.get(target) >= 16400;
    return { asElement: () => present ? { click: async () => clicks.push(target) } : null, dispose: async () => {} };
  };
  f.page.evaluate = async () => ({ready:true, signature:'stable'});
  const result = await f.flow.prePublish(f.page, {onEvent:f.onEvent});
  assert.equal(result.fallback, false);
  assert.deepEqual(clicks, ['/marketplace/create', '/marketplace/create/item']);
  assert.deepEqual(f.navigations, ['/marketplace']);
  assert.equal(f.events.filter(e => e.step === 'navigation_warning').length,0);
});

test('the direct route never probes a menu or scrolls', async () => {
  const f = fixture(() => 0.82);
  f.page.evaluateHandle = () => assert.fail('menu lookup');
  assert.deepEqual(await f.flow.prePublish(f.page), { flow: 7, fallback: false });
  assert.deepEqual(f.navigations, ['/marketplace/create/item']);
  assert.deepEqual(f.moves, []);
});

test('losing a proxy lease cannot trigger direct fallback or more interaction', async () => {
  const f = fixture();
  f.page.browser = () => ({ __ctIsolatedFlow: { proxyRequired: true, rail: { isProxyArmed: false, operationSnapshot: () => ({ closed: true, healthy: false }) } } });
  await assert.rejects(f.flow.prePublish(f.page), /interaction_without_healthy_proxy_turn/);
  assert.deepEqual(f.navigations, []);
  assert.deepEqual(f.moves, []);
});

test('an expired operation budget prevents any page access', async () => {
  const f = fixture();
  f.page.browser = () => ({ __ctIsolatedFlow: { deadlineAt: Date.now() - 1 } });
  await assert.rejects(f.flow.prePublish(f.page), /navigation_budget_exhausted/);
  assert.deepEqual(f.navigations, []);
});

test('shuffle keeps exactly the six fields; location and publish never enter the shuffle', async () => {
  const orders = new Set();
  for (const rng of [() => 0, () => 0.4, () => 0.99999]) {
    const f = fixture(rng), done = [];
    const order = await f.flow.fillFields(Object.fromEntries(FIELDS.map(field => [field, async () => done.push(field)])));
    assert.deepEqual([...order].sort(), [...FIELDS].sort());
    assert.deepEqual(done, order);
    orders.add(order.join(','));
  }
  assert.equal(orders.size, 3);
});

test('a failed field stops the sequence without pretending to publish or proceeding', async () => {
  const f = fixture(() => 0.99999), done = [];
  const actions = Object.fromEntries(FIELDS.map(field => [field, async () => { done.push(field); if (field === 'price') throw Error('field failure'); }]));
  await assert.rejects(f.flow.fillFields(actions), /field failure/);
  assert.deepEqual(done, ['photos', 'title', 'price']);
  await assert.rejects(f.flow.fillFields({}), /missing_compose_action/);
});

test('post-publication A waits 8–15 seconds, without navigating or closing a tab itself', async () => {
  const f = fixture();
  assert.deepEqual(await f.flow.postPublish(f.page, { confirmed: true }), { ok: true, choice: 'A' });
  assert.equal(f.time(), 8000);
  assert.deepEqual(f.navigations, []);
});

for (const [rng, choice, destination] of [[0.5, 'B', '/marketplace/you/selling'], [0.99, 'C', '/']]) {
  test('post-publication ' + choice + ' stays inside its timed scroll window', async () => {
    const f = fixture(() => rng);
    assert.deepEqual(await f.flow.postPublish(f.page, { confirmed: true }), { ok: true, choice });
    assert.deepEqual(f.navigations, [destination]);
    assert(f.time()>=15000&&f.time()<480000);
    assert.ok(f.moves.length > 0);
  });
}

test('an unconfirmed publication never starts post-publication browsing', async () => {
  const f = fixture();
  assert.equal((await f.flow.postPublish(f.page)).skipped, true);
  assert.equal(f.time(), 0);
  assert.deepEqual(f.navigations, []);
});

test('renewal prelude has one gradual gesture and does not create a renewal task or navigate to ID', async () => {
  const f = fixture();
  assert.deepEqual(await f.flow.beforeRenewal(f.page), { ok: true });
  assert.deepEqual(f.navigations, ['/marketplace']);
  assert.equal(f.moves.length, 6);
});

test('a failed optional tail preserves the already confirmed publication and never retries it', async () => {
  const f = fixture(() => 0.5);
  f.page.goto = async () => { throw Error('ERR_CONNECTION_RESET'); };
  const result = await f.flow.postPublish(f.page, { confirmed: true, onEvent: f.onEvent });
  assert.equal(result.skipped, true);
  assert.equal(f.events.filter(row => row.step === 'navigation_warning').length, 1);
});

test('when creation already opened the item form, the second transition does not reload it', async () => {
  const f = fixture(() => 0.3), clicks = [];
  let current = 'https://www.facebook.com/marketplace';
  f.page.url = () => current;
  f.page.evaluateHandle = async (_, { paths: [target] }) => ({
    asElement: () => target === '/marketplace/create' ? { click: async () => {
      clicks.push(target); current += '/create/item/?ref=fixture';
    } } : null, dispose: async () => {}
  });
  f.page.evaluate = async () => ({ ready: true, signature: 'stable' });
  const result = await f.flow.prePublish(f.page, { onEvent: f.onEvent });
  assert.equal(result.fallback, false);
  assert.deepEqual(clicks, ['/marketplace/create']);
  assert.deepEqual(f.navigations, ['/marketplace']);
  assert.ok(f.events.some(e => e.step === 'item_route_reached' && e.via === 'already_open'));
});

test('a same-path foreign origin never counts as the requested form', async () => {
  const f = fixture(() => 0.3);
  f.page.url = () => 'https://example.org/marketplace/create/item?private=value';
  f.page.evaluateHandle = async (_, {paths:[target]}) => ({
    asElement: () => target === '/marketplace/create' ? {click: async()=>{}} : null, dispose: async()=>{}
  });
  f.page.evaluate = async () => ({ready:true,signature:'stable'});
  const result = await f.flow.prePublish(f.page,{onEvent:f.onEvent});
  assert.equal(result.fallback,true);
  assert.equal(f.events.find(e=>e.step==='navigation_warning').atPage,'other');
  assert.doesNotMatch(JSON.stringify(f.events),/example\.org|private/);
});
