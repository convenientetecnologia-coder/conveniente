'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

test('Index pulse keeps its maximum timer delay and only logs material stalls', () => {
  const source = fs.readFileSync(path.join(__dirname, 'indexLifecycle.js'), 'utf8');
  const body = source.slice(source.indexOf('function writeHeartbeat()'), source.indexOf('function noteUnexpectedDead()'));
  let now = 10000;
  const rows = [], events = [];
  class Clock extends Date { static now() { return now; } }
  const ctx = { Date: Clock, role: 'index', ensureDir() {}, bootTs: 1,
    lastHeartbeatAt: 0, maxHeartbeatDelayMs: 0, lastHeartbeatDelayAt: null,
    process, os: require('node:os'), HEART_PATH: 'memory', lastHeavyHeartbeatAt: now,
    heavyHeartbeatCache: null, require() { throw Error('optional diagnostics unavailable'); },
    writeJsonAtomic(_, row) { rows.push({ ...row }); }, append(event, data) { events.push({ event, ...data }); }
  };
  vm.runInNewContext(body + '\nglobalThis.pulse = writeHeartbeat;', ctx);
  ctx.pulse();
  now += 5000; ctx.pulse();
  assert.equal(rows.at(-1).heartbeatDelayMs, 0);
  assert.equal(events.length, 0);
  now += 85000; ctx.pulse();
  assert.equal(rows.at(-1).heartbeatDelayMs, 80000);
  assert.equal(rows.at(-1).maxHeartbeatDelayMs, 80000);
  assert.equal(events.length, 1);
  assert.equal(events[0].event, 'index_event_loop_delay');
  now += 5000; ctx.pulse();
  assert.equal(rows.at(-1).heartbeatDelayMs, 0);
  assert.equal(rows.at(-1).maxHeartbeatDelayMs, 80000);
  assert.equal(rows.at(-1).lastHeartbeatDelayAt, now - 5000);
  assert.equal(events.length, 1);
});
