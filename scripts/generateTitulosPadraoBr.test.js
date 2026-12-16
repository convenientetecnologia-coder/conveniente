'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const config = require('./serverConfig');
const { classify, OUTPUT } = require('./generateTitulosPadraoBr');
const catalog = require('./itemTitleCatalog');

test('arquivo publicado: 200 mil frases distintas, filtros, posições e proporções exatas', () => {
  const rows = JSON.parse(fs.readFileSync(OUTPUT, 'utf8'));
  assert.equal(rows.length, 200000);
  const seen = new Set(), plurals = [];
  const count = { frete: 0, mudanca: 0, carreto: 0 };
  const positions = { frete: new Set(), mudanca: new Set(), carreto: new Set() };
  const blocks = new Set();
  for (const [i, title] of rows.entries()) {
    const text = title.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
    assert.ok(title && title.length <= 80 && title === title.trim(), title);
    assert.doesNotMatch(text, /,|furgao|regiao|geladeira|entrega de loja|preco justo|valor acessivel|promocao|barato|24h|imbativel|garantido/);
    const key = text.replace(/[^a-z0-9]+/g, ' ').trim();
    assert.ok(!seen.has(key), title);
    seen.add(key);
    const terms = key.match(/\b(?:fretes?|mudancas?|carretos?)\b/g);
    assert.equal(terms?.length, 1, title);
    if (terms[0].endsWith('s')) plurals.push(title);
    const kind = terms[0].replace(/s$/, '');
    assert.equal(classify(title), kind, title);
    if (kind === 'frete') assert.match(key, /\b(compras|loja|marketplace)\b/);
    if (kind === 'mudanca') {
      const rest = title.replace(/Caminhão Baú Pequeno|Caminhão Pequeno|Caminhão Baú|Caminhonete Aberta|Caminhonete Particular|Utilitário Particular|Utilitário Espaçoso/g, '');
      assert.doesNotMatch(rest, /Caminhão|Caminhonete|Utilitário/);
    }
    positions[kind].add(key.startsWith(terms[0]) ? 'inicio' : key.endsWith(terms[0]) ? 'fim' : 'meio');
    count[kind]++;
    blocks.add(kind);
    if ((i + 1) % 1000 === 0) {
      assert.equal(blocks.size, 3, 'mistura por bloco');
      blocks.clear();
    }
  }
  assert.equal(seen.size, 200000);
  assert.deepEqual(count, { frete: 92000, mudanca: 90000, carreto: 18000 });
  assert.deepEqual(plurals.sort(), ['Carretos de Sofá e Cama', 'Mudanças com Utilitário Particular']);
  for (const group of Object.values(positions)) assert.equal(group.size, 3);
});

test('validador rejeita palavras proibidas, misturas, plurais indevidos e ausência de contexto', () => {
  for (const suffix of ['FURGÃO', 'regiao', 'Geladeira', 'Entrega de Loja', 'Preço Justo',
    'valor acessível', 'promocao', 'barato', '24h', 'Imbatível', 'garantido', ',']) {
    assert.equal(classify('Frete de Compras ' + suffix), null);
  }
  for (const title of ['Frete', 'Frete de Encomendas', 'Frete de Loja e Mudança', 'Carreto com Frete de Compras',
    'Carretos de Móveis', 'Mudanças com Caminhão Baú', 'Fretes de Loja']) assert.equal(classify(title), null);
});

test('índice publicado confere no worker e acessa bytes UTF-8 da primeira à última linha', () => {
  const raw = fs.readFileSync(OUTPUT);
  const data = JSON.parse(raw);
  const status = catalog.status(config.DEFAULTS);
  assert.deepEqual(status, { ok: true, pack: 'titulospadraobr', file: 'titulospadraobr.json',
    count: 200000, sha256: createHash('sha256').update(raw).digest('hex') });
  for (const i of [0, 1, 657, 65535, 65536, 126123, 199998, 199999]) {
    assert.equal(catalog.pick(OUTPUT, 'm', () => (i + 0.5) / data.length), data[i]);
  }
  for (let i = 0; i < 256; i++) {
    const rng = () => i / 256;
    assert.doesNotMatch(catalog.pick(OUTPUT, 'p', rng), /Mudança|Caminhão/);
    assert.doesNotMatch(catalog.pick(OUTPUT, 'g', rng), /Frete|Caminhonete|Utilitário/);
  }
  assert.throws(() => catalog.pick(__filename, 'M'), /catalog_size_invalid/);
});

test('seleção real do Robe e painel preservam os dois legados e o padrão dos EUA', () => {
  assert.equal(config.DEFAULTS.robe.itemTitlesPack, 'titulospadraobr');
  assert.equal(config.pinItemTitlesPack('br', null), 'titulospadraobr');
  assert.equal(config.pinItemTitlesPack('us', 'titulospadraobr'), 'titulosEUA');
  const specs = config.listItemTitlesPacks();
  assert.equal(specs.find(p => p.id === catalog.PACK).label, 'Padrão BR Novo (Validado)');
  const source = fs.readFileSync(path.join(__dirname, 'robe.js'), 'utf8');
  const panel = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const fn = source.slice(source.indexOf('function readJsonSafe('), source.indexOf('function writeJsonAtomic('));
  assert.match(source, /const titulo = pickRandomItemTitulo\(photoSize\)/);
  for (const id of [catalog.PACK, 'titulos', 'titulosBR']) {
    assert.equal(config.pinItemTitlesPack('br', id), id);
    assert.ok(panel.includes('option value="' + id + '"'));
    const run = vm.runInNewContext(fn + '\npickRandomItemTitulo', {
      fs, path, itemTitleCatalog: catalog,
      serverConfig: {
        readServerConfigEffective: () => ({ robe: { itemTitlesPack: id } }),
        resolveItemTitlesPath: key => path.join(__dirname, '..', 'dados', specs.find(p => p.id === key).file)
      }
    });
    if (id === catalog.PACK) {
      assert.ok(classify(run('M')));
      assert.doesNotMatch(run('G'), /Frete/);
      assert.doesNotMatch(run('P'), /Mudança/);
    } else {
      const originals = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'dados', id + '.json')));
      assert.ok(originals.includes(run('P')));
    }
  }
});
