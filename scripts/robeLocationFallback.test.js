'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const readiness = require('./robeLocationReadiness');

const city = 'Curitiba';
const first = 'Bairro Ausente';
const second = 'Hauer';

function fixtureQueue(t, { directed = false } = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'robe-location-test-'));
  fs.mkdirSync(path.join(folder, 'dados'));
  const cycle = path.join(folder,'dados','locais_ciclo.json');
  t.after(() => {
    fs.rmSync(cycle, {force:true});
    fs.rmdirSync(path.dirname(cycle));
    fs.rmdirSync(folder);
  });
  const initial = { curitiba: { order: [first, second], used: [], invalid: {} } };
  if (directed) initial.curitiba__bairro_teste = { order:[first], used: [], invalid: {} };
  fs.writeFileSync(cycle, JSON.stringify(initial));
  const module = { exports:{} };
  vm.runInNewContext(fs.readFileSync(require.resolve('./locais'), 'utf8'), {
    __dirname: path.join(folder,'scripts'), module,
    require: name => {
      if (name === './utils.js') return { slugify: text => text.toLowerCase() };
      if (name === './countryGeo.js') return { listLocations: () => [first, second] };
      if (name === 'os') return { homedir: () => folder };
      return require(name);
    }
  });
  return { locais:{...module.exports,auditFailure:()=>{}}, initial, read:()=>JSON.parse(fs.readFileSync(cycle,'utf8')) };
}

test('attempt exclusions do not consume or invalidate the original location for another publication', async t => {
  const {locais, initial, read}=fixtureQueue(t);
  assert.equal((await locais.nextLocationForCity(city,{exclude:[first]})).location,second);
  assert.deepEqual(read(),initial);
  assert.equal((await locais.nextLocationForCity(city)).location,first);
  assert.equal((await locais.nextLocationForCity(city,{exclude:[first,second]})).error,'sem_localizacoes_na_tentativa');
  assert.deepEqual(read(),initial);
});

test('failed autocomplete stops after three distinct candidates, including any city name fallback', async () => {
  const source = fs.readFileSync(require.resolve('./robe'), 'utf8');
  const start = source.indexOf('async function preencherLocalizacao('), end = source.indexOf('async function findFileInputInFrame(', start);
  const typed = [], audited = [], events = [];
  const candidates = ['Bairro 1', 'Bairro 2', 'Bairro 3', 'Bairro 4'];
  const run = vm.runInNewContext(source.slice(start, end) + ';preencherLocalizacao', {
    ensureMaisDetalhesAberto: async () => true,
    buildLocaisScopeOptions: () => null,
    listingHistory: { store: () => ({ read: async () => [] }) },
    locais: {
      nextLocationForCity: async (_, { exclude }) => ({ ok: true, location: candidates.find(location => !exclude.has(location)) }),
      auditFailure: (_city, location) => audited.push(location)
    },
    stepLog: { appendJSONL: (_profile, _flow, row) => events.push(row) },
    require: name => ({
      './robeLocationReadiness': { replaceQuery: async (_, _input, location) => typed.push(location), selectSuggestion: async () => ({ ok: false, reason: 'autocomplete_empty' }) },
      './robeFormDetails': { findField: async () => ({ dispose: async () => {} }) },
      './robeFailureEvidence': { read: async () => ({ locationInputs: [], options: [], listboxes: [] }) },
      './uiCadence': { pause: async () => {} },
      './interactionBudget': { timeout: (_, duration) => duration }
    })[name]
  });
  await assert.rejects(run({}, city, null, { nome: 'fixture', attId: 'first' }), /robe_location_candidates_exhausted/);
  assert.deepEqual(typed, candidates.slice(0, 3));
  assert.deepEqual(audited, candidates.slice(0, 3));
  assert.equal(events.find(row => row.step === 'location_attempts_exhausted')?.limit, 3);
  typed.length = 0;
  await assert.rejects(run({}, city, null, { nome: 'fixture', attId: 'next' }), /robe_location_candidates_exhausted/);
  assert.deepEqual(typed, candidates.slice(0, 3));
});

test('the actual Robe location flow skips an empty scoped autocomplete and selects the next city candidate on the same page', {timeout:30000}, async t => {
  const {locais, initial, read}=fixtureQueue(t,{directed:true});
  const browser=await require('puppeteer').launch({headless:true,args:['--no-sandbox','--disable-background-networking']});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  await page.setContent(`<form>
    <input aria-label="Localização" aria-controls="places" aria-expanded="true">
    <div id="places" role="listbox"></div><button id="advance" type="button" disabled>Avançar</button>
    <script>
      const input=document.querySelector('input'),menu=document.querySelector('#places');
      window.selected=[];
      input.oninput=()=>{
        menu.replaceChildren();
        input.setAttribute('aria-expanded','true');
        if (input.value===${JSON.stringify(first)}) menu.innerHTML='<div role="status">Nenhum resultado encontrado</div>';
        if (input.value===${JSON.stringify(second)}) {
          menu.innerHTML='<div id="correct" role="option">Hauer, Curitiba - PR</div>';
        }
      };
      input.addEventListener('keydown', event => {
        if (event.key==='ArrowDown' && document.querySelector('#correct')) {
          event.preventDefault();
          input.setAttribute('aria-activedescendant','correct');
        }
        if (event.key==='Enter' && input.getAttribute('aria-activedescendant')==='correct') {
          event.preventDefault();
          window.selected.push(input.value); input.value='Hauer, Curitiba - PR';
          input.setAttribute('aria-expanded','false'); menu.replaceChildren();
          document.querySelector('#advance').disabled=false;
        }
      });
    </script></form>`);
  const source=fs.readFileSync(require.resolve('./robe'),'utf8');
  const begin=source.indexOf('async function preencherLocalizacao(');
  const end=source.indexOf('async function findFileInputInFrame(',begin);
  assert.ok(begin>=0&&end>begin);
  const events=[];
  const run=vm.runInNewContext(source.slice(begin,end)+';preencherLocalizacao',{
    listingHistory:{store:()=>({read:async()=>[]})},
    locais, ensureMaisDetalhesAberto:async()=>true, dismissOpenListbox:async()=>{},
    buildLocaisScopeOptions: scope=>({ scopeId:'bairro_teste', locations:scope.locationPool }),
    stepLog:{appendJSONL:(_profile,_flow,event)=>events.push(event)},
    require:name=>{
      if(name==='./robeFormDetails')return {findField:page=>page.$('input')};
      if(name==='./uiCadence')return {pause:async()=>{}};
      return require(name);
    }
  });
  const result=await run(page,city,{scope:'directed',locationPool:[first]},{nome:'fixture',attId:'test'});
  assert.equal(result.location,second);
  assert.equal(result.source,'city_queue');
  assert.equal(result.method,'keyboard');
  assert.equal(result.value,'Hauer, Curitiba - PR');
  assert.equal(result.scope,null);
  assert.deepEqual(await page.evaluate(()=>window.selected),[second]);
  const misses=events.filter(event=>event.step==='location_candidate_skipped');
  assert.equal(misses.length,1);
  assert.equal(misses[0].reason,'autocomplete_empty');
  assert.equal(misses[0].location,first);
  assert.equal(events.filter(event=>event.step==='location_autocomplete_diagnostic').length,1);
  assert.deepEqual(read(),initial);
  assert.equal((await locais.nextLocationForCity(city)).location,first);
});

test('a selector timeout is a candidate miss only while the authority remains healthy', async () => {
  const error = Object.assign(Error('timed out'), {name:'TimeoutError'});
  const page = {waitForFunction:async()=>{throw error;}};
  assert.deepEqual(await readiness.selectSuggestion(page,{},second,city), {ok:false,reason:'autocomplete_no_matching_option'});
  const flow={proxyRequired:true,rail:{isProxyArmed:true,operationSnapshot:()=>({healthy:true})}};
  page.browser=()=>({__ctIsolatedFlow:flow});
  page.waitForFunction=async()=>{flow.rail.isProxyArmed=false;throw error;};
  await assert.rejects(readiness.selectSuggestion(page,{},second,city),/without_healthy_proxy_turn/);
});
