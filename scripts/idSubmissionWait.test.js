'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(require.resolve('./robePostPublishId'), 'utf8');
function fixture({networkError = false, healthy = true, confirmationAt = Infinity} = {}) {
  let now = 0, reads = 0, navigationChecks = 0, reloads = 0;
  const context = {
    Date: {now: () => now},
    deadlineLeft: deadline => deadline - now,
    sleep: async ms => { now += ms; },
    require: name => {
      assert.equal(name, './interactionLease');
      return {wait: async () => { if (!healthy) throw Error('interaction_without_healthy_proxy_turn:isolated'); }};
    },
    detectIdWizardScreen: async () => {
      navigationChecks++;
      if (networkError) throw Error('identity_proxy_navigation_failed:ERR_TUNNEL_CONNECTION_FAILED');
      return 'unknown';
    },
    isSuccessScreen: async () => { reads++; return now >= confirmationAt; },
    readUploadProblem: async () => null,
    logEvt() {},
    POLL_SUCCESS_MS: 180000,
    POLL_AFTER_REFRESH_MS: 60000,
    NAV_TIMEOUT_MS: 120000,
    WAIT_FEED_SETTLE_MS: 10000,
    isPendingReviewScreen: async () => false,
    isClassicSubmittedScreen: async () => true,
    closeSuccessDialog: async () => true
  };
  const start = source.indexOf('async function waitForSuccessScreen(');
  const end = source.indexOf('async function clickProntoIfPresent(', start);
  context.waitForSuccessScreen = vm.runInNewContext(source.slice(start, end) + '\nwaitForSuccessScreen', context);
  const finishStart = source.indexOf('async function finishAfterEnviar(');
  const finishEnd = source.indexOf('async function finishAlreadySubmitted(', finishStart);
  const finish = vm.runInNewContext(source.slice(finishStart, finishEnd) + '\nfinishAfterEnviar', context);
  const page = {reload: async () => { reloads++; }};
  return {wait: options => context.waitForSuccessScreen(page, options), finish: options => finish(page, options), stats: () => ({now, reads, navigationChecks, reloads})};
}

test('ID submission keeps waiting for a slow explicit confirmation', async () => {
  const f = fixture({confirmationAt: 170000});
  assert.equal(await f.wait({maxMs: 180000, deadlineAt: 300000}), true);
  assert.equal(f.stats().now, 170000);
});

test('an actual Chrome tunnel error after Enviar remains a transport error and does not reload or report success', async () => {
  const f = fixture({networkError: true});
  await assert.rejects(f.finish({deadlineAt: 900000}), /identity_proxy_navigation_failed:ERR_TUNNEL_CONNECTION_FAILED/);
  assert.equal(f.stats().reloads, 0);
  assert.equal(f.stats().reads, 0);
});

test('an unhealthy chair blocks submission observation before reading the page', async () => {
  const f = fixture({healthy: false, confirmationAt: 0});
  await assert.rejects(f.wait({maxMs: 180000, deadlineAt: 300000}), /interaction_without_healthy_proxy_turn/);
  assert.equal(f.stats().navigationChecks, 0);
  assert.equal(f.stats().reads, 0);
});

test('absence of confirmation stays unconfirmed within the deadline', async () => {
  const f = fixture();
  assert.equal(await f.wait({maxMs: 180000, deadlineAt: 90000}), false);
  assert.equal(f.stats().now, 90000);
});
