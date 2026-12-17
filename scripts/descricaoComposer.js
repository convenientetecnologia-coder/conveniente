'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const FILE = 'descricoespadraobr.json';
const MATRIX_PATH = path.join(__dirname, '..', 'dados', FILE);
const STATE_PATH = path.join(__dirname, '..', 'dados', 'descricao_composer_state.json');
const NAMESPACE_COUNT = 65537n;
const PREVIEW_NAMESPACE = 65536;
const FORBIDDEN = /(?<!\p{L})(?:fretes?|carretos?|mudanças?|transportes?|mantas?|cordas?|caminh(?:ão|ões)|furg(?:ão|ões)|utilitários?|carretinhas?|freteiros?)(?!\p{L})/iu;
const EXPECTED_STRUCTURES = [
  ['M1', 'M2', 'catalog', 'closing'], ['M2', 'M1', 'catalog', 'closing'],
  ['catalog', 'M1', 'M2', 'closing'], ['catalog', 'M2', 'M1', 'closing'],
  ['M1', 'catalog', 'M2', 'closing'], ['M2', 'catalog', 'M1', 'closing']
];
const digest = value => createHash('sha256').update(value).digest('hex');
function namespaceForHost(hostId) {
  if (!String(hostId || '').trim()) throw Error('description_host_identity_missing');
  return Number(BigInt('0x' + digest(String(hostId).trim().toLowerCase())) % BigInt(PREVIEW_NAMESPACE));
}
function choose(n, k) {
  let value = 1;
  for (let i = 1; i <= k; i++) value = value * (n - i + 1) / i;
  return Math.round(value);
}
function validateMatrices(matrix) {
  for (const [key, count] of Object.entries({ M1: 30, M2: 30, M4: 25, items: 52, closings: 30 })) {
    const list = matrix[key];
    if (!Array.isArray(list) || list.length !== count || new Set(list).size !== count ||
      list.some(s => typeof s !== 'string' || !s.trim() || s !== s.replace(/\s+/gu, ' ').trim() || FORBIDDEN.test(s) || s === s.toUpperCase())) {
      throw Error('description_matrix_invalid:' + key);
    }
  }
  if (matrix.version !== 1 || JSON.stringify(matrix.structures) !== JSON.stringify(EXPECTED_STRUCTURES)) throw Error('description_structures_invalid');
  if (new Set([...matrix.M1, ...matrix.M2]).size !== 60 || matrix.M1.concat(matrix.M2).some(s => !s.endsWith('.') || s.slice(0, -1).includes('.')) || matrix.M4.some(s => !s.endsWith(':'))) {
    throw Error('description_blocks_ambiguous');
  }
  return matrix;
}
function prepare(matrix) {
  validateMatrices(matrix);
  const sum = [6, 7, 8].reduce((total, size) => total + choose(matrix.items.length, size), 0);
  const count = BigInt(sum) * BigInt(matrix.M1.length * matrix.M2.length * matrix.M4.length * matrix.closings.length * matrix.structures.length);
  const signature = digest(JSON.stringify(matrix));
  const halfBits = BigInt(Math.ceil(count.toString(2).length / 2));
  return { matrix, signature, count, halfBits, mask: (1n << halfBits) - 1n };
}
let cached;
function loadCatalog() {
  const stat = fs.statSync(MATRIX_PATH), key = [stat.size, stat.mtimeMs, stat.ctimeMs].join(':');
  if (cached?.key !== key) cached = { key, ...prepare(JSON.parse(fs.readFileSync(MATRIX_PATH, 'utf8'))) };
  return cached;
}
function catalogInfo() {
  const data = loadCatalog();
  return { file: FILE, bytes: fs.statSync(MATRIX_PATH).size, M1: 30, M2: 30, M4: 25, items: 52, closings: 30,
    structures: 6, combinationsBeforeLengthFilter: String(data.count), sha256: data.signature };
}
function render(data, globalIndex) {
  if (globalIndex < 0n || globalIndex >= data.count) throw Error('description_sequence_exhausted');
  // A Feistel permutation plus cycle-walking shuffles identifiers without
  // replacement. Unlike independently drawing random strings, this cannot
  // collide for different reserved IDs, including IDs from other servers.
  let rank = globalIndex;
  for (let walk = 0; ; walk++) {
    if (walk >= 128) throw Error('description_permutation_budget');
    let left = rank >> data.halfBits, right = rank & data.mask;
    for (let round = 0; round < 8; round++) {
      const mixed = BigInt('0x' + digest(data.signature + ':' + round + ':' + right)) & data.mask;
      [left, right] = [right, left ^ mixed];
    }
    rank = (left << data.halfBits) | right;
    if (rank < data.count) break;
  }
  const take = list => { const value = list[Number(rank % BigInt(list.length))]; rank /= BigInt(list.length); return value; };
  const matrix = data.matrix, m1 = take(matrix.M1), m2 = take(matrix.M2), m4 = take(matrix.M4);
  const closing = take(matrix.closings), structure = take(matrix.structures);
  let combination = Number(rank), size = 6;
  while (size < 8 && combination >= choose(matrix.items.length, size)) {
    combination -= choose(matrix.items.length, size); size++;
  }
  const selected = [];
  let start = 0;
  for (let remaining = size; remaining > 0; remaining--) {
    for (let index = start; index <= matrix.items.length - remaining; index++) {
      const block = choose(matrix.items.length - index - 1, remaining - 1);
      if (combination < block) { selected.push(matrix.items[index]); start = index + 1; break; }
      combination -= block;
    }
  }
  // Order varies deterministically with the unique combination, not with time.
  const bytes = Buffer.from(digest(globalIndex.toString()), 'hex');
  for (let index = selected.length - 1; index > 0; index--) {
    const other = bytes[index] % (index + 1); [selected[index], selected[other]] = [selected[other], selected[index]];
  }
  const items = selected.slice(0, -1).join(', ') + ' e ' + selected.at(-1);
  const blocks = { M1: m1, M2: m2, catalog: `${m4} ${items}.`, closing };
  const description = structure.map(key => blocks[key]).join(' ');
  if (FORBIDDEN.test(description)) throw Error('description_forbidden_vocabulary');
  return description.length >= 260 && description.length <= 480 ? description : null;
}
function processAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code !== 'ESRCH'; }
}
async function reserveRange(statePath, namespace, signature, count = 256) {
  await fsp.mkdir(path.dirname(statePath), { recursive: true });
  const lockPath = statePath + '.lock', started = Date.now();
  let lock;
  while (!lock) {
    try {
      lock = await fsp.open(lockPath, 'wx');
      await lock.writeFile(JSON.stringify({ pid: process.pid, at: Date.now() }));
    } catch (error) {
      if (lock) { await lock.close(); await fsp.unlink(lockPath).catch(() => {}); throw error; }
      if (error.code !== 'EEXIST') throw error;
      try {
        const stat = await fsp.stat(lockPath);
        if (Date.now() - stat.mtimeMs > 10000) {
          let owner = null;
          try { owner = JSON.parse(await fsp.readFile(lockPath, 'utf8')); } catch {}
          if (!processAlive(owner?.pid)) await fsp.unlink(lockPath);
        }
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (Date.now() - started >= 4000) throw Error('description_state_busy');
      await new Promise(resolve => setTimeout(resolve, 10 + Math.floor(Math.random() * 20)));
    }
  }
  try {
    const records = [];
    let existing = 0;
    for (const file of [statePath, statePath + '.last-good']) {
      try {
        const raw = await fsp.readFile(file, 'utf8'); existing++;
        try {
          const state = JSON.parse(raw);
          if (state.version !== 1 || state.namespace !== namespace || state.signature !== signature || !/^\d+$/.test(state.nextSequence)) throw Error('state_mismatch');
          records.push(BigInt(state.nextSequence));
        } catch {}
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    if (existing && !records.length) throw Error('description_state_corrupt_or_changed');
    const first = records.reduce((a, b) => a > b ? a : b, 0n), next = first + BigInt(count);
    const state = JSON.stringify({ version: 1, namespace, signature, nextSequence: next.toString() });
    // A fixed-size replica is written first. Recovery burns unused IDs instead
    // of reusing any ID that may already have produced an advertisement.
    for (const file of [statePath + '.last-good', statePath]) {
      // Exclusivity is already held: two fixed temporary names also bound disk
      // usage if a worker loses power halfway through an atomic write.
      const tmp = file + '.tmp';
      const handle = await fsp.open(tmp, 'w');
      try { await handle.writeFile(state); await handle.sync(); } finally { await handle.close(); }
      await fsp.rename(tmp, file);
    }
    return { first, end: next };
  } finally { await lock.close(); await fsp.unlink(lockPath).catch(() => {}); }
}
function createComposer({ matrix, namespace, statePath = STATE_PATH, reserve } = {}) {
  const data = matrix ? prepare(matrix) : loadCatalog();
  if (!Number.isInteger(namespace) || namespace < 0 || namespace >= Number(NAMESPACE_COUNT)) throw Error('description_namespace_invalid');
  let next = 0n, end = 0n, tail = Promise.resolve();
  const allocate = reserve || (() => reserveRange(statePath, namespace, data.signature));
  async function generate() {
    for (let attempt = 0; attempt < 1000; attempt++) {
      if (next >= end) {
        const range = await allocate(); next = BigInt(range.first); end = BigInt(range.end);
        if (next < 0n || end <= next) throw Error('description_range_invalid');
      }
      const index = next++ * NAMESPACE_COUNT + BigInt(namespace);
      const description = render(data, index);
      if (description) return description;
    }
    throw Error('description_length_combinations_exhausted');
  }
  return { nextDescription() {
    const result = tail.then(generate); tail = result.catch(() => {}); return result;
  } };
}
let runtime;
function nextDescription() {
  if (!runtime) {
    const hostId = fs.readFileSync(path.join(__dirname, '..', 'dados', '.telemetry_hostid'), 'utf8').trim();
    runtime = createComposer({ namespace: namespaceForHost(hostId) });
  }
  return runtime.nextDescription();
}
module.exports = { FILE, MATRIX_PATH, STATE_PATH, FORBIDDEN, PREVIEW_NAMESPACE, createComposer, nextDescription, namespaceForHost, catalogInfo, validateMatrices };
