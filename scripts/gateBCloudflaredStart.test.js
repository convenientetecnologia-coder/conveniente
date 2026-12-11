'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

function harness({ alive = false } = {}) {
  const source = fs.readFileSync(require('node:path').join(__dirname, '..', 'index.js'), 'utf8');
  const start = source.includes('  let cloudflaredStartInFlight = null;')
    ? source.indexOf('  let cloudflaredStartInFlight = null;')
    : source.indexOf('  const spawnCloudflaredToken = async (token) => {');
  const end = source.indexOf('  const sleepMs =', start);
  let releaseCleanup;
  const cleanup = new Promise(resolve => { releaseCleanup = resolve; });
  const children = [];
  let reaps = 0;
  const context = {
    __gateBCloudflaredChild: alive ? { pid: 111, exitCode: null } : null,
    __gateBRuntime: {},
    __isGateBCloudflaredChildAlive: () => !!context.__gateBCloudflaredChild && context.__gateBCloudflaredChild.exitCode == null,
    __markGateBCloudflaredStartedFromChild() {},
    ensureCloudflaredExe: async () => 'cloudflared.exe',
    __gateBCloudflaredLogPath: () => 'cloudflared.log',
    __gateBUpdateRuntime() {},
    fs: { mkdirSync() {}, openSync() { throw Error('no log fd in test'); } },
    path: require('node:path'),
    logger: { warn() {}, info() {} },
    process,
    require(name) {
      if (name === 'child_process') return { spawn() {
        const child = new EventEmitter();
        child.pid = 200 + children.length;
        child.exitCode = null;
        children.push(child);
        return child;
      } };
      if (name === './scripts/orphanReaper.js') return { async reapCloudflaredOrphans({ keepPid }) {
        reaps++;
        await cleanup;
        // Model CIM enumerating after startup: every new process is visible.
        for (const child of children) if (child.pid !== keepPid) child.exitCode = 1;
      } };
      throw Error('unexpected require: ' + name);
    }
  };
  vm.runInNewContext(source.slice(start, end) + '\nglobalThis.startTunnel = spawnCloudflaredToken;', context);
  return { start: context.startTunnel, children, releaseCleanup, reaps: () => reaps };
}
const tick = () => new Promise(resolve => setImmediate(resolve));

test('finishes orphan cleanup before spawning the new connector', async () => {
  const h = harness();
  const result = h.start('test-token');
  await tick();
  const beforeCleanup = h.children.length;
  h.releaseCleanup();
  assert.equal(await result, true);
  assert.equal(beforeCleanup, 0, 'new connector must not be visible to its own orphan cleanup');
  assert.equal(h.children.length, 1);
  assert.equal(h.children[0].exitCode, null);
});

test('overlapping startup calls share one cleanup and one connector', async () => {
  const h = harness();
  const a = h.start('test-token');
  const b = h.start('test-token');
  await tick();
  h.releaseCleanup();
  assert.deepEqual(await Promise.all([a, b]), [true, true]);
  assert.equal(h.reaps(), 1);
  assert.equal(h.children.length, 1);
  assert.equal(h.children[0].exitCode, null);
});

test('a live connector is kept without starting orphan cleanup', async () => {
  const h = harness({ alive: true });
  assert.equal(await h.start('test-token'), true);
  h.releaseCleanup();
  assert.equal(h.reaps(), 0);
  assert.equal(h.children.length, 0);
});
