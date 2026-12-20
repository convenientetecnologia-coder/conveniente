'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const catalog = require('./itemTitleCatalog');

const expected = { P: { '100':420, '101':180 }, M: { '110':420, '111':180 }, G: { '010':400 } };
const patterns = [ /\bfretes?\b/iu, /\bmudan[çc]as?\b/iu, /\bcarretos?\b/iu ];
const mixes = title => patterns.map(term => Number(term.test(title))).join('');

test('each sized file has the exact requested mix, both pair orders and no duplicate titles', () => {
  for (const [size, distribution] of Object.entries(expected)) {
    const titles = require(`../dados/titulos_${size}.json`);
    assert.equal(new Set(titles.map(title => title.toLocaleLowerCase('pt-BR'))).size, titles.length);
    const counts = {};
    for (const title of titles) counts[mixes(title)] = (counts[mixes(title)] || 0) + 1;
    assert.deepEqual(counts, distribution);
    if (size === 'P') {
      assert.equal(titles.filter(title => /fretes? e carretos?/i.test(title)).length, 90);
      assert.equal(titles.filter(title => /carretos? e fretes?/i.test(title)).length, 90);
    }
    if (size === 'M') {
      assert.equal(titles.filter(title => mixes(title) === '110' && /fretes? e mudanças?/i.test(title)).length, 210);
      assert.equal(titles.filter(title => mixes(title) === '110' && /mudanças? e fretes?/i.test(title)).length, 210);
      const orders = [
        /frete mudança e carreto/i, /frete carreto e mudança/i, /mudança frete e carreto/i,
        /mudança carreto e frete/i, /carreto frete e mudança/i, /carreto mudança e frete/i
      ];
      for (const order of orders) assert.equal(titles.filter(title=>order.test(title)).length,30);
    }
  }
});

test('all three packs use the requested commercial wording without narrow cargo or calendar labels', () => {
  for (const size of ['P','M','G']) {
    const titles = require(`../dados/titulos_${size}.json`);
    for (const slogan of [/pediu chegou/i,/chamou a gente vai/i,/aqui e agora/i,/24 horas/i,/na promoção/i,/no melhor preço/i,/preço baixo/i]) {
      assert.ok(titles.some(title=>slogan.test(title)),`Missing ${slogan} for ${size}`);
    }
    for (const title of titles) {
      assert.match(title,/^[\p{L}\p{N}]+(?: [\p{L}\p{N}]+)*$/u);
      assert.ok(title.length <= 75, title);
      assert.doesNotMatch(title,/\b(?:domingo|sábado|segunda|terça|quarta|quinta|sexta|manhã|tarde|fim de semana|lojas?|apartamentos?|caixas?|cargas?)\b/iu);
    }
  }
});

test('the actual Robe title picker keys off the folder used by a fallback photo', () => {
  const source = fs.readFileSync(require.resolve('./robe'), 'utf8');
  const start = source.indexOf('function pickRandomItemTitulo(');
  const end = source.indexOf('function writeJsonAtomic(', start);
  const selection = source.match(/^    const photoSize = .*;\r?\n    const titulo = .*;$/m);
  assert.ok(start >= 0 && end > start && selection);
  const outputs = vm.runInNewContext(`${source.slice(start,end)}
    ['p','m','g','root'].map(usedScope => {
      const pick={usedScope}; const postingSize='G';
      ${selection[0]}
      return titulo;
    });`, {
    itemTitleCatalog: catalog, path, stepLog: { appendJSONL() {} }, nome: 'account', attId: 'attempt',
    serverConfig: { readServerConfigEffective: () => ({robe:{itemTitlesPack:'titulosPMG'}}), resolveItemTitlesPath: () => 'tituloscampeoes.json' },
    readJsonSafe: () => ['título da raiz']
  });
  for (const [i, size] of ['P','M','G'].entries()) assert.ok(require(`../dados/titulos_${size}.json`).includes(outputs[i]));
  assert.equal(outputs[3],'título da raiz');
});

test('explicit Champions selection overrides P/M/G and P/M/G fallback reports the file actually used', () => {
  const config = require('./serverConfig');
  assert.equal(config.validateServerConfigPayload({ robe: { itemTitlesPack: 'titulosPMG' } }).ok, true);
  assert.equal(config.buildNormalizedConfig({ robe: { itemTitlesPack: 'titulosPMG' } }).robe.itemTitlesPack, 'titulosPMG');
  const source = fs.readFileSync(require.resolve('./robe'), 'utf8');
  const code = source.slice(source.indexOf('function pickRandomItemTitulo('), source.indexOf('function writeJsonAtomic('));
  let pack = 'tituloscampeoes', unavailable = false, sizedCalls = 0;
  const actual = vm.runInNewContext(code + ';pickRandomItemTitulo', {
    path, readJsonSafe: file => JSON.parse(fs.readFileSync(file, 'utf8')),
    serverConfig: { ...config, readServerConfigEffective: () => ({ robe: { itemTitlesPack: pack } }) },
    itemTitleCatalog: { ...catalog, pickSized: size => { sizedCalls++; if (unavailable) throw Error('size_pack_unavailable'); return catalog.pickSized(size); } }
  });
  const champions = require('../dados/tituloscampeoes.json');
  for (const size of ['P','M','G']) {
    let metadata; assert(champions.includes(actual(size, row => metadata = row)));
    assert.equal(metadata.file, 'tituloscampeoes.json'); assert.equal(metadata.fallback, null);
  }
  assert.equal(sizedCalls, 0);
  pack = 'titulosPMG';
  for (const size of ['P','M','G']) {
    let metadata; assert(require(`../dados/titulos_${size}.json`).includes(actual(size, row => metadata = row)));
    assert.equal(metadata.file, `titulos_${size}.json`); assert.equal(metadata.pack, 'titulosPMG');
  }
  unavailable = true;
  for (const size of ['P', null]) {
    let metadata; assert(champions.includes(actual(size, row => metadata = row)));
    assert.equal(metadata.file, 'tituloscampeoes.json'); assert.equal(metadata.requestedPack, 'titulosPMG');
    assert.equal(metadata.fallback, size ? 'size_pack_unavailable' : 'photo_size_unknown');
  }
});
