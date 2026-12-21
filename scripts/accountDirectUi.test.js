'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { create } = require('./accountDirectUi');
test('work drains an active read, skips observations and yields queued replies only at a safe checkpoint', async () => {
  const gate = create(); const order = []; let finish;
  const read = gate.run(() => new Promise(resolve => { finish = resolve; order.push('read'); }));
  await Promise.resolve(); let acquired = false;
  const work = gate.acquireWork().then(release => { acquired = true; return release; });
  await Promise.resolve(); assert.equal(acquired, false);
  finish(); await read; const release = await work;
  assert.equal((await gate.run(() => assert.fail('read must not touch draft'))).skipped, true);
  let answered = false;
  const reply = gate.run(() => { order.push('reply'); answered = true; return {ok:true}; }, {reply:true});
  await Promise.resolve(); assert.equal(answered, false); assert.equal(gate.pending(), 1);
  order.push('publish_ok'); await gate.checkpoint(); assert.equal((await reply).ok, true);
  assert.deepEqual(order, ['read','publish_ok','reply']); await release(); assert.equal(gate.workActive(), false);
});
test('one failed reply does not discard other replies or leak ownership', async () => {
  const gate = create(), release = await gate.acquireWork();
  const a = gate.run(() => { throw Error('send failed'); }, {reply:true}); const rejected = assert.rejects(a, /send failed/);
  let sent = false; const b = gate.run(() => { sent = true; }, {reply:true});
  await release(); await rejected; await b; assert(sent); assert.equal(gate.active(), 0); assert.equal(gate.workActive(), false);
});
test('cancellation removes a queued reply and disconnect returns retryable status', async () => {
  const gate = create(), release = await gate.acquireWork(), controller = new AbortController();
  const pending = gate.run(() => assert.fail('canceled job ran'), {reply:true,signal:controller.signal});
  const rejected = assert.rejects(pending); controller.abort(); await rejected;
  assert.equal(gate.pending(), 0);
  const other = gate.run(() => assert.fail('disconnected job ran'), {reply:true}); gate.close();
  assert.equal((await other).retryable, true); await release();
});
