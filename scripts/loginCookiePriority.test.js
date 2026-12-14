'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = file => fs.readFileSync(path.join(__dirname, file), 'utf8').replace(/\r/g, '');

for (const mode of ['', 'phone', 'gen']) {
  test(`modo legado não muda a rede do Virtus: ${mode || 'sem proxy'}`, () => {
    const cfg = require('./serverConfig').buildNormalizedConfig({ proxyMode: mode, robe: { publishWithProxy: true } }, {});
    assert.equal(cfg.proxyMode, '');
    assert.equal(cfg.robe.publishWithProxy, true);
  });
}

for (const proxy of ['', 'http://synthetic-proxy:8080']) {
  test(`Chrome respeita a rota configurada: ${proxy ? 'proxy' : 'rede normal'}`, () => {
    const source = read('browser.js');
    const start = source.indexOf('function buildAccountChromeLaunchArgs(');
    const end = source.indexOf('function accountChromeLaunchConfig(', start);
    const build = vm.runInNewContext(source.slice(start, end) + '\nbuildAccountChromeLaunchArgs', {
      browserLanguageVoice: () => ({ navigatorLanguage: 'pt-BR' }), process: { env: {} }
    });
    const args = Array.from(build(proxy));
    assert.equal(args.some(arg => arg.startsWith('--proxy-server=')), !!proxy);
    if (proxy) assert.ok(args.includes('--proxy-server=' + proxy));
    assert.equal(args.includes('--no-proxy-server'), false);
  });
}

test('Virtus ignora flags antigas de proxy, mas o Robe isolado mantém seu túnel', () => {
  const source = read('browser.js');
  const start = source.indexOf('function buildAccountChromeLaunchArgs(');
  const end = source.indexOf('function accountChromeLaunchConfig(', start);
  const build = vm.runInNewContext(source.slice(start, end) + '\nbuildAccountChromeLaunchArgs', {
    browserLanguageVoice: () => ({ navigatorLanguage: 'pt-BR' }),
    process: { env: { CHROME_EXTRA_ARGS: '--proxy-server=http://old:80 --proxy-pac-url=http://old/pac --disable-gpu' } }
  });
  const direct = Array.from(build('', { directNetwork: true }));
  assert.ok(direct.includes('--no-proxy-server'));
  assert.equal(direct.some(arg => arg.startsWith('--proxy-')), false);
  const isolated = Array.from(build('127.0.0.1:12345'));
  assert.deepEqual(isolated.filter(arg => arg.startsWith('--proxy-')), ['--proxy-server=127.0.0.1:12345']);
  assert.ok(isolated.includes('--disable-gpu'));
});

for (const enabled of [false, true]) {
  test(`remediation checks native profile even with saved-cookie switch: ${enabled}`, async () => {
    const source = read('worker.js');
    const start = source.indexOf('      // 4) Inspect the native Chrome session');
    const end = source.indexOf('      // 5) validar loginRequired', start);
    assert.ok(start > 0 && end > start);
    const calls = [];
    const result = await vm.runInNewContext('(async () => { ' + source.slice(start, end) + '; return sessionRestored; })()', {
      require: name => name === './loginPolicy' ? {cookieLoginEnabled:()=>enabled} : ({
        assertAllowed: async () => ({ok:true}),
        tryExistingPcSession: async () => { calls.push('cookies'); return { in: true }; },
        openFreshLoginPage: async () => {},
        attemptCredentialRelogin: async () => { calls.push('password'); return { ok: true }; }
      }),
      manifestStore: { read: async () => ({ login: 'synthetic-user', password: 'synthetic-pass' }) },
      ctrl: { trabalhando: false, browser: { pages: async () => [{}] } },
      recordLoginFlow:async()=>{}, nome: 'test', pushStep: () => {}, beginCredentialAttempt: async () => true
    });
    assert.equal(result, true);
    assert.deepEqual(calls, ['cookies']);
  });
}

for (const enabled of [true, false]) {
  test(`cadastro preserves an already authenticated local session: switch=${enabled}`, async () => {
    const source = read('browser.js');
    const start = source.indexOf("  const pcLogin = require('./pcSessionLogin.js');", source.indexOf('async function configureProfile('));
    const end = source.indexOf('  try {\n    provisionAudit.append', start);
    assert.ok(start > 0 && end > start);
    const calls = [];
    const result = await vm.runInNewContext('(async () => { ' + source.slice(start, end) + '; return sessionIn; })()', {
      require: name => name === './loginPolicy' ? {cookieLoginEnabled:()=>enabled} : ({
        assertAllowed: async () => ({ok:true}),
        tryExistingPcSession: async () => { calls.push('cookies'); return { in: true }; },
        openFreshLoginPage: async () => { calls.push('fresh-login'); },
        attemptCredentialRelogin: async () => { calls.push('password'); return { ok: true }; }
      }),
      manifest: { login: 'synthetic-user', password: 'synthetic-pass' }, p0: {}, nome: 'test', dbg: false
    });
    assert.equal(result, true);
    assert.deepEqual(calls, ['cookies']);
  });
}

test('native session inspection has no imported-jar reader or injection callback',async()=>{
 const source=read('pcSessionLogin.js'),start=source.indexOf('async function tryExistingPcSession('),end=source.indexOf('\nasync function collectFreshCookies',start);
 let options;const restored=vm.runInNewContext('('+source.slice(start,end)+')',{require:name=>name==='./pcSessionRestore'?{run:async o=>{options=o;return {in:false,reason:'native_credentials_required'}}}:require(name),manifestStore:{read:async()=>{throw Error('must not read saved cookies')}},HOME_URL:'https://fixture.test',Error});
 const result=await restored({setCookie(){throw Error('must not inject')},goto(){throw Error('must not navigate')}},'fixture');
 assert.equal(require('./loginPolicy').authMode(),'password_first');assert.equal(result.in,false);assert.equal(result.reason,'native_credentials_required');assert.equal(options.canRestore,false);assert.equal(options.inject,undefined);
});
