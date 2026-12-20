'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm'), crypto = require('node:crypto');
const { Coordinator } = require('./carrierV2/indexCoordinator');
const { OperationClient } = require('./carrierV2/client');
const stages = require('./carrierV2/operationStages');
test('Index forwards the immutable batch size to proxy admission and rejects a conflicting retry', async () => {
  let received;
  const coordinator = new Coordinator({ acquire: async options => {
    received = options;
    return { operationId: crypto.randomUUID(), hop: {}, snapshot: () => ({ healthy: true, batchSize: options.batchSize }), close: async () => {} };
  } });
  const job = { id: crypto.randomUUID(), nome: 'account', purpose: 'publish', batchSize: 4 };
  coordinator.enqueue(job, 'worker');
  for (let n = 0; n < 100 && !received; n++) await new Promise(resolve => setTimeout(resolve, 1));
  assert.equal(received.batchSize, 4);
  assert.throws(() => coordinator.enqueue({ ...job, batchSize: 3 }, 'worker'), /proxy_job_conflict/);
  assert.throws(() => coordinator.enqueue({ ...job, id: crypto.randomUUID(), purpose: 'renew' }, 'worker'), /invalid_proxy_batch/);
});
test('the real HTTP client includes batchSize in the admission body, before the lease is activated', async () => {
  const client = new OperationClient({ baseUrl: 'http://127.0.0.1:1', allowLoopbackTest: true, serverId: crypto.randomUUID() });
  let request;
  client.request = async (_path, body) => { request = body; return { state: 'granted', operationId: body.operationId }; };
  client.controlRequest = async () => ({ state: 'active', binding: {} });
  await client.acquire({ accountId: 'account', type: 'publish', batchSize: 20, eligiblePhoneIds: ['p001'] });
  assert.equal(request.batchSize, 20); assert.equal(request.type, 'publish');
});
test('actual rail clears old response evidence for each next item and refuses an unconfirmed predecessor', async () => {
  const source = fs.readFileSync(require.resolve('./robeRail'), 'utf8');
  const a = source.indexOf('      beginPublication('), b = source.indexOf('      borrowLease()', a);
  const row = { type: 'publish', sent: false, result: 'not_started' };
  let cleaned = 0;
  const context = { destroyed: false, cycleBusy: false, activePurpose: 'publish', batchSize: 4,
    evidence: { cleanup: () => cleaned++ }, clickTraffic: {}, publicationStage: undefined,
    carrierOperation: { snapshot: () => ({ ...row, stages: row.stageResults, healthy: true }), confirm: stage => stages.confirm(row, Date.now(), stage) } };
  const api = vm.runInNewContext('({' + source.slice(a, b) + '})', context);
  api.beginPublication(1); assert.equal(cleaned, 1); assert.equal(context.evidence, null);
  await api.confirmPublication();
  api.beginPublication(2); assert.equal(context.publicationStage, 'publish_2');
  stages.begin(row, context.publicationStage);
  assert.throws(() => api.beginPublication(3), /previous_unconfirmed/);
  await api.confirmPublication(); api.beginPublication(3);
  assert.equal(context.publicationStage, 'publish_3');
});
