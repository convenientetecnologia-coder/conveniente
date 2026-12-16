'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PACK = 'titulospadraobr';
const FILE = PACK + '.json';
const COUNT = 200000;
// Conteúdo auditado da versão publicada. Não escolher títulos de uma cópia parcial.
const DIGEST = 'ef0dfe2a6ad9c33b9a290240f3b45ae9e2459b53aae6fbade614d824f8811cd1';
let cache;

// O gerador grava uma string JSON por linha em UTF-8 com LF. Guardar somente os
// deslocamentos de bytes (~782 KiB por worker). A leitura usa o mesmo descritor
// do fstat, inclusive quando um deploy substitui o arquivo durante a seleção.
function indexFor(fd, filename) {
  const { ino, size, mtimeMs, ctimeMs } = fs.fstatSync(fd);
  const key = [filename, ino, size, mtimeMs, ctimeMs].join('|');
  if (cache?.key === key) {
    if (cache.error) throw Error(cache.error);
    return cache;
  }
  if (size < COUNT * 4 || size > COUNT * 400) throw Error('catalog_size_invalid');
  const offsets = new Uint32Array(COUNT + 1);
  const chunk = Buffer.allocUnsafe(65536);
  const hash = crypto.createHash('sha256');
  let base = 0, lines = 0;
  while (base < size) {
    const bytes = fs.readSync(fd, chunk, 0, Math.min(chunk.length, size - base), base);
    if (!bytes) throw Error('catalog_read_incomplete');
    const part = chunk.subarray(0, bytes);
    hash.update(part);
    for (let pos = part.indexOf(10); pos !== -1; pos = part.indexOf(10, pos + 1)) {
      if (lines <= COUNT) offsets[lines] = base + pos + 1;
      lines++;
    }
    base += bytes;
  }
  const sha256 = hash.digest('hex');
  if (lines !== COUNT + 2 || sha256 !== DIGEST) {
    cache = { key, error: 'catalog_integrity_failed' };
    throw Error(cache.error);
  }
  cache = { key, offsets, sha256, count: lines - 2 };
  return cache;
}

function withFile(filename, action) {
  const fd = fs.openSync(filename, 'r');
  try { return action(fd, indexFor(fd, filename)); }
  finally { fs.closeSync(fd); }
}

function readTitle(fd, index, row) {
  const { offsets, count } = index;
  const start = offsets[row];
  const length = offsets[row + 1] - start - (row === count - 1 ? 1 : 2);
  const bytes = Buffer.allocUnsafe(length);
  if (fs.readSync(fd, bytes, 0, length, start) !== length) throw Error('catalog_record_incomplete');
  return JSON.parse(bytes.toString('utf8'));
}

function fits(title, size) {
  if (size === 'P') return !/\bMudanças?\b|Caminhão/.test(title);
  if (size === 'G') return !/\bFrete\b|Utilitário|Caminhonete/.test(title);
  return true;
}

function pick(filename, size, random = Math.random) {
  const scope = String(size || '').toUpperCase();
  return withFile(filename, (fd, index) => {
    let row = Math.floor(random() * index.count);
    // Amostragem uniforme entre os elegíveis. Em caso de RNG repetido, a
    // varredura é limitada a uma volta e nunca troca o porte nem o arquivo.
    for (let i = 0; i < 24 + index.count; i++) {
      const title = readTitle(fd, index, row);
      if (fits(title, scope)) return title;
      row = i < 23 ? Math.floor(random() * index.count) : (row + 1) % index.count;
    }
    throw Error('catalog_no_eligible_title');
  });
}

function status(config) {
  const pack = config?.robe?.itemTitlesPack;
  if (pack !== PACK) return { pack: pack || null };
  try {
    const filename = path.join(__dirname, '..', 'dados', FILE);
    return withFile(filename, (fd, index) => ({
      pack, file: FILE, ok: true, count: index.count, sha256: index.sha256
    }));
  } catch (e) {
    return { pack, file: FILE, ok: false, error: e.code || e.message };
  }
}

module.exports = { PACK, FILE, pick, status };
