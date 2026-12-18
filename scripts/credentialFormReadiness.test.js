'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function observe({ pathname = '/login/', text = '', loading = false, password = false, iframe = false } = {}) {
  const source = fs.readFileSync(path.join(__dirname, 'credentialForm.js'), 'utf8');
  const match = source.match(/ready = await page\.evaluate\(([\s\S]*?), priorRejection, rejectionLine\);/);
  assert.ok(match, 'read the actual post-submit observation callback');
  const passwordInput = { getClientRects: () => [1] };
  const context = {
    location: { pathname },
    getComputedStyle: () => ({ visibility: 'visible' }),
    document: {
      readyState: loading ? 'loading' : 'complete',
      body: { innerText: text },
      querySelectorAll: selector => selector.includes('input[type="password"]') && password ? [passwordInput] : [],
      querySelector: selector => selector.startsWith('iframe[') && iframe ? {} : null
    }
  };
  return vm.runInNewContext('(' + match[1] + ')', context)(false, '^\\s*informacoes de login incorretas[.!]?\\s*$');
}

for (const pathname of ['/two_step_verification/authentication/', '/checkpoint/step/', '/auth_platform/step/']) {
  test('post-submit transition returns the boolean accepted by the wait loop: ' + pathname, () => {
    assert.equal(observe({ pathname }), true);
  });
}

test('mounted transition iframe also returns boolean true when the parent body has no text', () => {
  assert.equal(observe({ iframe: true }), true);
});

test('loading, a still-visible password form, and an empty document do not become ready', () => {
  assert.equal(observe({ loading: true, iframe: true }), 'loading');
  assert.equal(observe({ pathname: '/checkpoint/step/', password: true }), 'password_form');
  assert.equal(observe(), 'empty_page');
});

test('explicit credential rejection keeps its distinct result', () => {
  assert.equal(observe({ password: true, text: 'Informações de login incorretas.' }), 'credentials_rejected');
});
