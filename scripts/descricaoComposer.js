'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const FILE = 'descricoespadraobr.json';
const MATRIX_PATH = path.join(__dirname, '..', 'dados', FILE);
// A separate, bounded state prevents the previous catalog's signature from
// blocking rollout or an old worker from overwriting the new sequence.
const STATE_PATH = path.join(__dirname, '..', 'dados', 'descricao_composer_state_v2.json');
const NAMESPACE_COUNT = 257n;
const PREVIEW_NAMESPACE = 256;
const FORBIDDEN = /(?<!\p{L})(?:sof[aá]s?|geladeiras?|fog(?:[aã]o|[oõ]es)|camas?|colch(?:[aã]o|[oõ]es)|guarda[\s\p{Pd}]*roupas?|arm[aá]rios?|mesas?|cadeiras?|racks?|estantes?|c[oô]modas?|freezers?|micro[\s\p{Pd}]*ondas|lavadoras?|m[aá]quinas?\s+de\s+lavar|televis(?:[aã]o|[oõ]es)|poltronas?|fretes?|carretos?|mudan[cç]as?|transportes?|mantas?|cordas?|caminh(?:[aã]o|[oõ]es)|furg(?:[aã]o|[oõ]es)|utilit[aá]ri[oa]s?|carretinhas?|freteiros?)(?!\p{L})/iu;
const PILLAR_COUNTS = { A:30, B:30, C:25, D:25, E:30 };
const PILLARS = Object.keys(PILLAR_COUNTS);
function permutations(keys) {
  return keys.length ? keys.flatMap((key,index)=>permutations(keys.filter((_,i)=>i!==index)).map(rest=>[key,...rest])) : [[]];
}
const ORDERS = permutations(PILLARS);
const digest = value => createHash('sha256').update(value).digest('hex');
function namespaceForHost(hostId) {
  if (!String(hostId || '').trim()) throw Error('description_host_identity_missing');
  return Number(BigInt('0x' + digest(String(hostId).trim().toLowerCase())) % BigInt(PREVIEW_NAMESPACE));
}
function validateMatrices(matrix) {
  for (const [key, count] of Object.entries(PILLAR_COUNTS)) {
    const list = matrix[key];
    if (!Array.isArray(list) || list.length !== count || new Set(list).size !== count ||
      list.some(s => typeof s !== 'string' || !s.trim() || s !== s.replace(/\s+/gu, ' ').trim() || FORBIDDEN.test(s) || s === s.toUpperCase())) {
      throw Error('description_matrix_invalid:' + key);
    }
  }
  if (matrix.version !== 2 || matrix.order !== 'shuffle_all_five' ||
      Object.keys(matrix).some(key=>!['version','order',...PILLARS].includes(key))) throw Error('description_structures_invalid');
  const all=PILLARS.flatMap(key=>matrix[key]);
  if (new Set(all).size !== 140 || all.some(s=>!s.endsWith('.') || s.slice(0,-1).includes('.'))) {
    throw Error('description_blocks_ambiguous');
  }
  const rules={
    A:[/venda|vendemos|comercializamos/,/diret/,/selecionad/,/revisad/,/garantia de funcionamento/],
    B:[/loja/,/parceira|parceria/,/estoque completo/],
    C:[/\bnov[oa]s\b/,/\busad[oa]s\b/,/\bseminov[oa]s\b/,/conservad/,/conferid/],
    D:[/sala|quarto|cozinha|escritorio|area de servico|casa|apartamento|comercio|dormitorio|residencia/],
    E:[/chat/,/disponibilidade/,/fotos/,/valores/,/retirada/,/entrega/]
  };
  for(const key of PILLARS)for(const text of matrix[key]){
    const plain=text.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
    if(rules[key].some(rule=>!rule.test(plain)))throw Error('description_pillar_missing:'+key);
  }
  const bounds=pick=>4+PILLARS.reduce((sum,key)=>sum+pick(...matrix[key].map(s=>s.length)),0);
  if(bounds(Math.min)<260||bounds(Math.max)>460)throw Error('description_matrix_length_invalid');
  return matrix;
}
function prepare(matrix) {
  validateMatrices(matrix);
  const count = PILLARS.reduce((total,key)=>total*BigInt(matrix[key].length),BigInt(ORDERS.length));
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
  return { file: FILE, version:2, bytes: fs.statSync(MATRIX_PATH).size, pillars:{...PILLAR_COUNTS},
    structures:ORDERS.length, minLength:260, maxLength:460, combinationsBeforeLengthFilter:String(data.count),
    combinationsPerNamespace:String(data.count/NAMESPACE_COUNT),stateFile:path.basename(STATE_PATH),sha256:data.signature };
}
function render(data, globalIndex) {
  if (globalIndex < 0n || globalIndex >= data.count) throw Error('description_sequence_exhausted');
  // A Feistel permutation plus cycle-walking shuffles identifiers without
  // replacement. Unlike independently drawing random strings, this cannot
  // collide for different reserved IDs across distinct server namespaces.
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
  const blocks=Object.fromEntries(PILLARS.map(key=>[key,take(data.matrix[key])]));
  const structure=take(ORDERS);
  const description = structure.map(key => blocks[key]).join(' ');
  if (FORBIDDEN.test(description)) throw Error('description_forbidden_vocabulary');
  return description.length >= 260 && description.length <= 460 ? description : null;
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
          if (state.version !== 2 || state.namespaceCount !== Number(NAMESPACE_COUNT) || state.namespace !== namespace || state.signature !== signature || !/^\d+$/.test(state.nextSequence)) throw Error('state_mismatch');
          records.push(BigInt(state.nextSequence));
        } catch {}
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    if (existing && !records.length) throw Error('description_state_corrupt_or_changed');
    const first = records.reduce((a, b) => a > b ? a : b, 0n), next = first + BigInt(count);
    const state = JSON.stringify({ version: 2, namespaceCount:Number(NAMESPACE_COUNT), namespace, signature, nextSequence: next.toString() });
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
