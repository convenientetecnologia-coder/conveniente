'use strict';
const fs = require('node:fs');
const { createHash, randomInt } = require('node:crypto');
const path = require('node:path');

const PACK = 'titulospadraobr';
const FILE = PACK + '.json';
const OUTPUT = path.join(__dirname, '..', 'dados', FILE);
const COUNT = 52400;
const DIGEST = '027caf5c668b0125ecf7fc49cdb6a6f42a4ef161c4e9ac9d2dca3b12480fefff';
const digest = data => createHash('sha256').update(data).digest('hex');
let cache;
const sizedCache = new Map();

function sizedFile(size) {
  const key = String(size || '').toUpperCase();
  return /^[PMG]$/.test(key) ? `titulos_${key}.json` : null;
}

function serviceMix(title) {
  return [ /\bfretes?\b/iu, /\bmudan[çc]as?\b/iu, /\bcarretos?\b/iu ]
    .map(term => Number(term.test(title))).join('');
}

function pickSized(size) {
  const file = sizedFile(size);
  if (!file) throw Error('titulos_porte_invalido');
  const filename = path.join(__dirname, '..', 'dados', file);
  const stat = fs.statSync(filename);
  const revision = `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
  let entry = sizedCache.get(file);
  if (entry?.revision !== revision) {
    const titles = JSON.parse(fs.readFileSync(filename, 'utf8'));
    const main = { 'titulos_P.json': '100', 'titulos_M.json': '110', 'titulos_G.json': '010' }[file];
    const secondary = { 'titulos_P.json': '101', 'titulos_M.json': '111' }[file];
    if (!Array.isArray(titles) || !titles.length || titles.some(title => typeof title !== 'string' || !title.trim())) {
      throw Error(`titulos_porte_vazio:${file}`);
    }
    const mixes = titles.map(serviceMix);
    const mainCount = mixes.filter(mix => mix === main).length;
    if (secondary ? mainCount * 10 !== titles.length * 7 || mixes.some(mix => mix !== main && mix !== secondary)
      : mainCount !== titles.length) throw Error(`titulos_porte_mix_invalido:${file}`);
    entry = { revision, titles };
    sizedCache.set(file, entry);
  }
  return entry.titles[randomInt(entry.titles.length)];
}

function fits(title, size) {
  if (size === 'P') return !/\bMudanças?\b|Caminhão/iu.test(title);
  if (size === 'G') return !/\bFrete\b|Utilitário|Caminhonete|Fiorino|Kombi|\bVan\b|Pick Up|Carretinha/iu.test(title);
  return true;
}

function catalog(filename) {
  const stat = fs.statSync(filename);
  const key = [filename, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join('|');
  if (cache?.key === key) {
    if (cache.error) throw Error(cache.error);
    return cache;
  }
  if (stat.size < COUNT * 4 || stat.size > COUNT * 400) throw Error('catalog_size_invalid');
  const raw = fs.readFileSync(filename);
  const sha256 = digest(raw);
  if (DIGEST !== sha256) {
    cache = { key, error: 'catalog_integrity_failed' };
    throw Error(cache.error);
  }
  const records = JSON.parse(raw.toString('utf8'));
  if (records.length !== COUNT) throw Error('catalog_count_invalid');
  const pools = {};
  for (const size of ['P', 'M', 'G']) {
    const eligible = [];
    for (let i = 0; i < records.length; i++) {
      if (fits(records[i], size)) eligible.push(i);
    }
    if (!eligible.length) throw Error('catalog_no_eligible_title');
    pools[size] = { bag: Uint32Array.from(eligible), remaining: 0 };
  }
  cache = { key, sha256, count: records.length, records, pools, previous: null };
  return cache;
}

// Um ciclo por porte e processo. Sem repetição dentro desse ciclo. Não há
// sincronização entre servidores. Não gravar nada no catálogo original.
function pick(filename, size) {
  const index = catalog(filename);
  const pool = index.pools[String(size || '').toUpperCase()] || index.pools.M;
  const bag = pool.bag;
  if (!pool.remaining) pool.remaining = bag.length;
  const last = pool.remaining - 1;
  let i = randomInt(pool.remaining);
  if (last > 0 && bag[i] === index.previous) i = (i + 1 + randomInt(last)) % pool.remaining;
  const selected = bag[i];
  bag[i] = bag[last];
  bag[last] = selected;
  pool.remaining--;
  index.previous = selected;
  return index.records[selected];
}

function status(config) {
  const pack = config?.robe?.itemTitlesPack;
  if (pack !== PACK) return { pack: pack || null };
  try {
    const { count, sha256 } = catalog(OUTPUT);
    return { pack, file: FILE, ok: true, count, sha256 };
  } catch (e) {
    return { pack, file: FILE, ok: false, error: e.code || e.message };
  }
}

module.exports = { PACK, FILE, COUNT, DIGEST, pick, status, sizedFile, pickSized };
