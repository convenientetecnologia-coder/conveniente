// scripts/locais.js
'use strict';

const fs = require('fs');
const path = require('path');
const utils = require('./utils.js');
const os = require('os');

// ===== [INÍCIO] Log de localizações ruins =====

function getDesktopDir() {
  const home = os.homedir();
  const desks = [path.join(home, 'Desktop'), path.join(home, 'Área de Trabalho')];
  for (const d of desks) {
    if (fs.existsSync(d)) return d;
  }
  return home;
}
const LOCALIZACOES_RUINS_FILE = path.join(getDesktopDir(), 'localizacoes_ruins.json');

function logBadLocation(cidade, location, reason) {
  let arr = [];
  try { arr = JSON.parse(fs.readFileSync(LOCALIZACOES_RUINS_FILE, "utf8")); } catch { arr = []; }
  // Cap em 500 entradas (remove mais antigas, sem piedade)
  if (arr.length > 500) arr.splice(0, arr.length - 500);
  // dedup por cidade+location
  const key = cidade + '|' + location;
  let found = arr.find(x => (x.cidade + '|' + x.location) === key);
  const now = new Date().toISOString();
  if (found) {
    found.reason = reason || found.reason;
    found.at = now;
  } else {
    arr.push({ cidade, location, reason, at: now });
  }
  // write com fsync robusto
  try {
    const tmp = LOCALIZACOES_RUINS_FILE + '.tmp';
    const fd = fs.openSync(tmp, 'w');
    try {
      fs.writeFileSync(fd, JSON.stringify(arr, null, 2), 'utf8');
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    try { fs.unlinkSync(LOCALIZACOES_RUINS_FILE); } catch {}
    try { fs.renameSync(tmp, LOCALIZACOES_RUINS_FILE); }
    catch {
      fs.copyFileSync(tmp, LOCALIZACOES_RUINS_FILE);
      try { fs.unlinkSync(tmp); } catch {}
    }
  } catch {}
}

// ===== [FIM] Log de localizações ruins =====

// Arquivos de dados
const DADOS_DIR = path.join(__dirname, '..', 'dados');
const CYCLE_FILE = path.join(DADOS_DIR, 'locais_ciclo.json');
const countryGeo = require('./countryGeo.js');

// Serialização simples para evitar corridas entre chamadas
let _queue = Promise.resolve();
function _serialize(fn) {
  const next = _queue.then(() => fn());
  _queue = next.catch(() => {}); // não interrompe cadeia
  return next;
}

// IO helpers
function readJsonSafe(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function writeJsonAtomic(file, obj) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    const fd = fs.openSync(tmp, 'w');
    try {
      fs.writeFileSync(fd, JSON.stringify(obj, null, 2), 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    try { fs.unlinkSync(file); } catch{}
    try { fs.renameSync(tmp, file); }
    catch {
      fs.copyFileSync(tmp, file);
      try { fs.unlinkSync(tmp); } catch{}
    }
    return true;
  } catch { return false; }
}
function ensureCycleFile() {
  if (!fs.existsSync(CYCLE_FILE)) writeJsonAtomic(CYCLE_FILE, {});
}
function loadCycle() {
  ensureCycleFile();
  const idx = readJsonSafe(CYCLE_FILE, {});
  // Sanitize
  for (const k of Object.keys(idx)) {
    const rec = idx[k];
    if (!rec || typeof rec !== 'object') { delete idx[k]; continue; }
    if (!Array.isArray(rec.order)) rec.order = [];
    if (!Array.isArray(rec.used)) rec.used = [];
    if (!rec.invalid || typeof rec.invalid !== 'object') rec.invalid = {};
  }
  return idx;
}
function saveCycle(idx) {
  return writeJsonAtomic(CYCLE_FILE, idx);
}

function dedupeLocations(input) {
  const out = [];
  const seen = new Set();
  for (const raw of (Array.isArray(input) ? input : [])) {
    const text = String(raw == null ? '' : raw).replace(/\r/g, '').trim();
    if (!text) continue;
    const key = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(text);
  }
  return out;
}

function buildScopeKey(cidade, scopeId = '') {
  const cityKey = utils.slugify(cidade || '');
  const scopeKey = utils.slugify(scopeId || '');
  if (!cityKey) return '';
  return scopeKey ? `${cityKey}__${scopeKey}` : cityKey;
}

// Carrega lista de localizações da cidade/escopo no arquivo do país atual. Sem fallback BR↔EUA.
function listLocsFromSource(cidade, { neighborhoodId = '', locations = null } = {}) {
  try {
    if (Array.isArray(locations)) return dedupeLocations(locations);
    if (neighborhoodId) return dedupeLocations(countryGeo.listLocationsByNeighborhood(cidade, neighborhoodId));
    return countryGeo.listLocations(cidade);
  } catch {
    return [];
  }
}

// Embaralha array (Fisher-Yates)
function shuffle(arr) {
  const a = arr.slice(0);
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i+1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// IMPORTANTE: ao reconstruir o ciclo, reincluímos TODAS as localizações e ZERAMOS invalid.
// Ou seja, inválidas só valem para o ciclo corrente; no próximo ciclo elas voltam a ser tentadas.
function rebuildCycleForCity(idx, cityKey, allLocs) {
  const order = shuffle(allLocs);
  idx[cityKey] = {
    order,
    used: [],
    invalid: {} // zera as inválidas a cada novo ciclo
  };
  return idx[cityKey];
}

/**
  Sugere a PRÓXIMA localização para a cidade (não avança o ciclo ainda).
  Garante que todas sejam percorridas 1x antes de repetir (ordem aleatória a cada ciclo).
  Localizações marcadas como inválidas são excluídas apenas no ciclo atual.
  @param {string} cidade
  @returns {Promise<{ok:true, cidadeKey:string, location:string}|{ok:false,error:string}>}
*/
async function nextLocationForScope(cidade, { scopeId = '', neighborhoodId = '', locations = null, exclude = [], history = null, random = Math.random } = {}) {
  return _serialize(async () => {
    const cityKey = buildScopeKey(cidade, scopeId || (neighborhoodId ? `bairro_${neighborhoodId}` : ''));
    if (!cityKey) return { ok: false, error: 'cidade_invalida' };

    const cycle = loadCycle();
    let rec = cycle[cityKey] || { order: [], used: [], invalid: {} };

    // Lista oficial da cidade
    const sourceLocs = listLocsFromSource(cidade, { neighborhoodId, locations });
    if (!sourceLocs.length) return { ok: false, error: 'sem_localizacoes_na_fonte' };
    const excluded = new Set(exclude);
    if (sourceLocs.every(location => excluded.has(location))) {
      return { ok: false, error: 'sem_localizacoes_na_tentativa' };
    }
    if (Array.isArray(history)) {
      const location = require('./robeListingHistory').chooseLocation(sourceLocs.filter(l => !excluded.has(l)), cidade, history, { random });
      return { ok: true, cidadeKey: cityKey, location, selection: 'account_clicks_80_20' };
    }

    // Necessita reconstruir?
    const currentSet = new Set(rec.order || []);
    const expectedSet = new Set(sourceLocs);
    const needRebuild = (
      rec.order.length === 0 ||
      rec.used.length >= rec.order.length ||
      expectedSet.size !== currentSet.size ||
      [...expectedSet].some(l => !currentSet.has(l))
    );

    if (needRebuild) {
      rec = rebuildCycleForCity(cycle, cityKey, sourceLocs);
      saveCycle(cycle);
    } else {
      // Sanitize usados que não estão no order atual
      rec.used = (rec.used || []).filter(u => rec.order.includes(u));
      cycle[cityKey] = rec;
      saveCycle(cycle);
    }

    // Remove da lista de candidatos as que foram invalidadas neste ciclo
    const invalidSet = new Set(Object.keys(rec.invalid || {}));
    const candidates = rec.order.filter(l => !rec.used.includes(l) && !invalidSet.has(l));
    const next = candidates.find(location => !excluded.has(location));
    if (next) return { ok: true, cidadeKey: cityKey, location: next };

    // The current publication may have exhausted its remaining candidates.
    // Start a regular new cycle, leaving its skipped locations in the order.
    rec = rebuildCycleForCity(cycle, cityKey, sourceLocs);
    saveCycle(cycle);
    return { ok: true, cidadeKey: cityKey, location: rec.order.find(location => !excluded.has(location)) };
  });
}

async function nextLocationForCity(cidade, options) {
  return nextLocationForScope(cidade, options);
}

/**
  Marca a localização como utilizada (avança 1 passo no ciclo).
  Se todas foram usadas, prepara ordem nova (embaralhada) para o próximo ciclo (reinclui inválidas).
  @param {string} cidade
  @param {string} location
*/
async function confirmUsedForScope(cidade, location, { scopeId = '', neighborhoodId = '', locations = null } = {}) {
  return _serialize(async () => {
    const cityKey = buildScopeKey(cidade, scopeId || (neighborhoodId ? `bairro_${neighborhoodId}` : ''));
    if (!cityKey || !location) return { ok: false, error: 'args_invalidos' };

    const cycle = loadCycle();
    let rec = cycle[cityKey] || { order: [], used: [], invalid: {} };

    const sourceLocs = listLocsFromSource(cidade, { neighborhoodId, locations });
    if (!sourceLocs.length) return { ok: false, error: 'sem_localizacoes_na_fonte' };

    // Se a ordem está vazia ou mudou a fonte, reconstrói
    const currentSet = new Set(rec.order || []);
    const expectedSet = new Set(sourceLocs);
    if (rec.order.length === 0 || expectedSet.size !== currentSet.size || [...expectedSet].some(l => !currentSet.has(l))) {
      rec = rebuildCycleForCity(cycle, cityKey, sourceLocs);
    }

    if (!Array.isArray(rec.used)) rec.used = [];
    if (rec.order.includes(location) && !rec.used.includes(location)) rec.used.push(location);

    // Final do ciclo? Inicia novo ciclo (reinclui todas, zera invalid)
    const allUsed = rec.used.length >= rec.order.length;
    if (allUsed) {
      rec = rebuildCycleForCity(cycle, cityKey, sourceLocs);
    }

    cycle[cityKey] = rec;
    saveCycle(cycle);
    return { ok: true };
  });
}

async function confirmUsed(cidade, location) {
  return confirmUsedForScope(cidade, location);
}

/**
  Marca uma localização como inválida (remove somente do ciclo atual).
  Útil quando o FB não encontra nada para aquele termo/nome.
  @param {string} cidade
  @param {string} location
  @param {string} [reason]
*/
async function reportInvalidForScope(cidade, location, reason, { scopeId = '', neighborhoodId = '', locations = null } = {}) {
  return _serialize(async () => {
    const cityKey = buildScopeKey(cidade, scopeId || (neighborhoodId ? `bairro_${neighborhoodId}` : ''));
    if (!cityKey || !location) return { ok: false, error: 'args_invalidos' };

    const cycle = loadCycle();
    const rec = cycle[cityKey] || { order: [], used: [], invalid: {} };
    rec.invalid = rec.invalid || {};
    rec.invalid[location] = { reason: reason || 'not_valid', when: Date.now() };

    // Remove da ordem/used se estiver — invalida só neste ciclo
    rec.order = (rec.order || []).filter(l => l !== location);
    rec.used = (rec.used || []).filter(l => l !== location);

    cycle[cityKey] = rec;
    saveCycle(cycle);

    // === [NOVO]: log de localização ruim ===
    logBadLocation(cidade, location, reason);
    // === [FIM NOVO] ===

    return { ok: true };
  });
}

async function reportInvalid(cidade, location, reason) {
  return reportInvalidForScope(cidade, location, reason);
}

/**
  Snapshot para depuração/monitoramento.
*/
async function snapshot(cidade) {
  return _serialize(async () => {
    const cityKey = utils.slugify(cidade || '');
    const cycle = loadCycle();
    if (!cityKey) return { ok: true, all: cycle };
    return { ok: true, cityKey, data: cycle[cityKey] || null };
  });
}

module.exports = {
  auditFailure: logBadLocation,
  nextLocationForScope,
  nextLocationForCity,
  confirmUsedForScope,
  confirmUsed,
  reportInvalidForScope,
  reportInvalid,
  snapshot
};
