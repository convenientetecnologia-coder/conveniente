// scripts/api_perfis.js
const fs = require('fs');
const path = require('path');
const os = require('os');
const issues = require('./issues.js');
const { getAvailableMB } = require('./utils.js'); // <<< ADICIONADO CONFORME INSTRUÇÃO
const logger = require('./logger.js');
const provisionAudit = require('./provisionAudit.js');

// --- HELPERS DE VALIDAÇÃO (conforme instrução) ---
const isValidSlug = s => typeof s === 'string' && /^[a-z0-9_-]+$/.test(s);
function assertPerfilExists(fileStore, nome) {
  if (!isValidSlug(nome)) throw new Error('nome invalido');
  const perfis = fileStore.loadPerfisJson();
  if (!perfis.find(p => p && p.nome === nome)) throw new Error('perfil inexistente');
}

function isAutomaticOpenAllOperator(op) {
  return /porteiro|daily_window/i.test(String(op || ''));
}

function readEncerrarGen(fileStore) {
  try {
    if (typeof fileStore.readEncerrarGen === 'function') return fileStore.readEncerrarGen();
    const d = fileStore.readJsonSafe(fileStore.desiredPath, {}) || {};
    return Number(d && d._encerrarGen) || 0;
  } catch {
    return 0;
  }
}

async function resumeCellsForHuman(workerClient, reason) {
  const why = String(reason || 'human').slice(0, 80);
  try { require('./cellLifecycle.js').setCellsStopped(false); } catch {}
  try { require('./bootIntent.js').clearHumanHold({ by: why }); } catch {}
  try {
    if (workerClient && typeof workerClient.resumeAfterStop === 'function') workerClient.resumeAfterStop();
  } catch {}
  if (workerClient && typeof workerClient.ensureCellsRunning === 'function') {
    return workerClient.ensureCellsRunning(why);
  }
  return { ok: false, error: 'cluster_not_ready' };
}

function resolveChromeUserDataRoot() {
  if (process.platform === 'win32') {
    const la = process.env.LOCALAPPDATA;
    if (la) return path.join(la, 'Google', 'Chrome', 'User Data');
    // Fallback defensivo
    return path.join(os.homedir(), 'AppData', 'Local', 'Google', 'Chrome', 'User Data');
  }
  // Fallback genérico (não usado no seu ambiente atual)
  return path.join(os.homedir(), '.config', 'google-chrome');
}

// ===== IMPORTAÇÃO DO p-limit NO TOPO (conforme instrução) =====
const pLimitImport = require('p-limit');
const pLimit = pLimitImport.default || pLimitImport;

// ===== IMPORTAÇÃO DO manifestStore (conforme PASSO 1) =====
const manifestStore = require('./manifestStore.js');
const opsState = require('./opsState.js');
const provisionLock = require('./provisionLock.js');
const serverConfig = require('./serverConfig.js');
const terminalAccountCleanupScheduler = require('./terminalAccountCleanupScheduler.js');
const networkRotation = require('./networkRotation.js');

module.exports = (app, workerClient, fileStore) => {
  const normalizeVirtusEngine = (v) => {
    const s = String(v || '').trim().toLowerCase();
    if (s === 'delta') return 'delta';
    if (s === 'legacy') return 'legacy';
    return null;
  };
  const readDesiredVirtusEngine = () => {
    try {
      const desired = fileStore.readJsonSafe(fileStore.desiredPath, { perfis: {} }) || {};
      const eng =
        (desired && desired._autoMode && desired._autoMode.engine) ||
        (desired && desired.autoMode && desired.autoMode.engine) ||
        (desired && desired.engine) ||
        '';
      return normalizeVirtusEngine(eng) || 'delta';
    } catch {
      return 'delta';
    }
  };
  const hasServerConfigFields = (payload) => {
    const p = (payload && typeof payload === 'object') ? payload : {};
    return !!(
      (p.cadastro && typeof p.cadastro === 'object') ||
      (p.virtus && typeof p.virtus === 'object') ||
      (p.capacity && typeof p.capacity === 'object') ||
      (p.robe && typeof p.robe === 'object') ||
      (p.memory && typeof p.memory === 'object') ||
      (p.networkRotation && typeof p.networkRotation === 'object') ||
      (p.dailyWindow && typeof p.dailyWindow === 'object') ||
      (p.marketplaceRenew && typeof p.marketplaceRenew === 'object') ||
      (p.terminalAccountCleanup && typeof p.terminalAccountCleanup === 'object') ||
      (p.country && (typeof p.country === 'object' || typeof p.country === 'string')) ||
      (p.pais && (typeof p.pais === 'object' || typeof p.pais === 'string'))
    );
  };
  const marketplaceRenewConfigChanged = (prev, next) => {
    const a = (prev && typeof prev === 'object') ? prev : {};
    const b = (next && typeof next === 'object') ? next : {};
    return (
      (!!a.enabled) !== (!!b.enabled) ||
      Number(a.windowStartHour || 0) !== Number(b.windowStartHour || 0) ||
      Number(a.windowStartMinute || 0) !== Number(b.windowStartMinute || 0) ||
      Number(a.windowEndHour || 0) !== Number(b.windowEndHour || 0) ||
      Number(a.windowEndMinute || 0) !== Number(b.windowEndMinute || 0) ||
      Number(a.scrollDaysMin || 0) !== Number(b.scrollDaysMin || 0) ||
      Number(a.scrollDaysMax || 0) !== Number(b.scrollDaysMax || 0)
    );
  };
  async function chromeAbertoNoCluster(nome) {
    try {
      await workerClient.sendWorkerCommand('get-status', {}, { timeoutMs: 2500, fresh: true, proveHud: true });
      if (workerClient && typeof workerClient.chromeProvado === 'function') {
        const proved = workerClient.chromeProvado(nome);
        if (proved === true || proved === false) return proved;
      }
    } catch {}
    return null;
  }
  const extractRequestedVirtusEngine = (payload) => {
    const p = (payload && typeof payload === 'object') ? payload : {};
    const candidates = [
      p.virtusEngine,
      p.engine,
      p.virtus && p.virtus.engine,
      p.autoMode && p.autoMode.engine,
      p._autoMode && p._autoMode.engine
    ];
    for (const c of candidates) {
      const eng = normalizeVirtusEngine(c);
      if (eng) return eng;
    }
    return null;
  };

  // ===== Maintenance: provision lock =====
  // GET status do lock (para diagnosticar maintenance_provision)
  app.get('/api/maintenance/provision-lock', (req, res) => {
    try {
      const cur = provisionLock.get();
      return res.json({ ok: true, active: !!(cur && cur.active), lock: cur && cur.lock ? cur.lock : null, lockPath: provisionLock.LOCK_PATH });
    } catch (e) {
      return res.json({ ok: false, error: (e && e.message) || String(e) });
    }
  });

  // POST force-release do lock (uso pós-crash). Seguro: lock é local ao host.
  app.post('/api/maintenance/provision-lock/release', (req, res) => {
    try {
      const cur = provisionLock.get();
      const owner = cur && cur.lock && cur.lock.owner ? String(cur.lock.owner) : '';
      const rr = provisionLock.release({ owner, force: true });
      try {
        provisionAudit.append({ ts: Date.now(), event: 'maintenance_force_release_provision_lock', ok: !!(rr && rr.ok), released: !!(rr && rr.released), owner: owner || null });
      } catch {}
      return res.json({ ok: true, released: !!(rr && rr.released), prevOwner: owner || null });
    } catch (e) {
      return res.json({ ok: false, error: (e && e.message) || String(e) });
    }
  });

  // ===== Admin: restart do worker (hot reload pos self_update) =====
  // Motivacao: self_update faz git pull no disco; sem restart, o worker continua rodando codigo antigo.
  function _isLocal(req) {
    try {
      const ip = String(req.ip || (req.connection && req.connection.remoteAddress) || (req.socket && req.socket.remoteAddress) || '').trim();
      return ip === '127.0.0.1' || ip === '::1' || ip.includes('::ffff:127.0.0.1');
    } catch { return false; }
  }
  app.post('/api/admin/restart-worker', (req, res) => {
    try {
      if (!_isLocal(req)) return res.status(403).json({ ok: false, error: 'forbidden_not_local' });
      if (!workerClient || typeof workerClient.forceRestartWorker !== 'function') {
        return res.json({ ok: false, error: 'workerClient_no_forceRestartWorker' });
      }
      const reason = String((req.body && req.body.reason) || req.headers['x-operator'] || 'api_admin_restart_worker').slice(0, 180);
      const r = workerClient.forceRestartWorker({ reason });
      try { provisionAudit.append({ ts: Date.now(), event: 'admin_restart_worker', ok: !!(r && r.ok), reason }); } catch {}
      return res.json({ ok: true, result: r || null });
    } catch (e) {
      return res.json({ ok: false, error: (e && e.message) || String(e) });
    }
  });

  // Listar todas as contas (útil para debug/testing)
  app.get('/api/perfis', (req, res) => {
    try {
      const loadedPerfis = fileStore.loadPerfisJson();
      const arr = Array.isArray(loadedPerfis) ? loadedPerfis : [];
      if (arr.length > 0) {
        return res.json({ ok: true, perfis: arr });
      }
      const snap = (() => {
        try {
          if (fileStore && typeof fileStore.getStatusSnapshot === 'function') return fileStore.getStatusSnapshot();
        } catch {}
        try {
          if (fileStore && typeof fileStore.getFullStatusSnapshot === 'function') return fileStore.getFullStatusSnapshot();
        } catch {}
        return null;
      })();
      const fallback = Array.isArray(snap && snap.perfis)
        ? snap.perfis.filter((p) => p && p.nome).map((p) => ({ ...p }))
        : [];
      return res.json({
        ok: true,
        perfis: fallback,
        fallback: fallback.length > 0 ? 'status_snapshot' : 'empty'
      });
    } catch (e) {
      logger.error('Erro fatal na rota listagem de perfis', { rota: '/api/perfis', error: e && e.message }, e);
      res.json({ ok: false, error: e && e.message || String(e) });
    }
  });

  app.get('/api/proxy-central/status', async (req, res) => {
    const mode = require('./proxyMode').read();
    const fail = (error) => res.json({
      ok: mode !== 'gen',
      mode,
      configured: false,
      proxies: [],
      error
    });
    try {
      const { readCtConfig, normalizeCtBaseUrl } = require('./ctConfig');
      const cfg = readCtConfig();
      let base = normalizeCtBaseUrl((cfg && cfg.ctBaseUrl) || process.env.CT_BASE_URL || process.env.CT_URL || '');
      if (!base) base = 'https://painel.convenientetecnologia.com';
      const secret = String((cfg && cfg.logIngestSecret) || process.env.LOG_INGEST_SECRET || '').trim();
      let hostId = '';
      try {
        hostId = String(fs.readFileSync(path.join(__dirname, '..', 'dados', '.telemetry_hostid'), 'utf8') || '').trim();
      } catch {}
      if (!secret || !hostId) return fail('ct_config_missing');
      const ac = new AbortController();
      const timer = setTimeout(() => { try { ac.abort(); } catch {} }, 8000);
      const resp = await fetch(String(base).replace(/\/+$/, '') + '/api/proxy-central/summary', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-log-secret': secret },
        body: JSON.stringify({ hostId }),
        signal: ac.signal
      });
      clearTimeout(timer);
      const j = await resp.json().catch(() => null);
      if (!resp.ok || !j || j.ok !== true) return fail('ct_unreachable');
      const proxies = (Array.isArray(j.proxies) ? j.proxies : []).map((row) => ({
        name: String(row && row.name || ''),
        kind: String(row && row.kind || ''),
        host: String(row && row.host || ''),
        port: Number(row && row.port || 0) || 0
      }));
      return res.json({ ok: true, mode, configured: proxies.length > 0, proxies });
    } catch {
      return fail('ct_unreachable');
    }
  });

  require('./robeV5').startRebalancer();
  app.get('/api/robe/v5',async(req,res)=>{try{
    const cfg=serverConfig.readServerConfigEffective(),v5=require('./robeV5'),accounts=await v5.roster();
    const state=v5.readState();res.json({ok:true,plan:v5.view(state,cfg,accounts)});
  }catch(error){res.status(503).json({ok:false,error:error.message})}});
  app.get('/api/server-config', (req, res) => {
    try {
      const totalMemMB = serverConfig.getTotalMemMB();
      const probe = (typeof serverConfig.ensurePersistedConfigLoaded === 'function')
        ? serverConfig.ensurePersistedConfigLoaded()
        : null;
      if (probe && probe.unreadable) {
        return res.json({
          ok: false,
          error: 'server_config_unreadable',
          meta: {
            source: 'unavailable',
            persisted: true,
            recovered: false,
            path: serverConfig.CONFIG_PATH,
            lastGoodPath: serverConfig.LAST_GOOD_PATH || null,
            totalMemMB
          }
        });
      }
      const effective = serverConfig.readServerConfigEffective({ totalMemMB });
      if (effective && effective.unreadable === true) {
        return res.json({
          ok: false,
          error: 'server_config_unreadable',
          meta: {
            source: 'unavailable',
            persisted: true,
            recovered: false,
            path: serverConfig.CONFIG_PATH,
            totalMemMB
          }
        });
      }
      const virtusEngine = readDesiredVirtusEngine();
      const persisted = effective && effective.persisted === true;
      const source = persisted ? 'file' : (effective && effective.source ? String(effective.source) : 'default');
      return res.json({
        ok: true,
        config: { ...effective, virtusEngine, persisted, unreadable: false },
        meta: {
          source,
          persisted,
          recovered: !!(effective && effective.recovered),
          newServer: persisted !== true,
          path: serverConfig.CONFIG_PATH,
          totalMemMB,
          itemTitlesPacks: (typeof serverConfig.listItemTitlesPacks === "function")
            ? serverConfig.listItemTitlesPacks()
            : [],
          countryPacks: (typeof serverConfig.listCountryPacks === "function")
            ? serverConfig.listCountryPacks()
            : []
        }
      });
    } catch (e) {
      return res.json({ ok: false, error: (e && e.message) || String(e) });
    }
  });

  app.post('/api/server-config', async (req, res) => {
    let postWriteMeta = {
      configSaved: false,
      config: null,
      workerRamDivisorChanged: false,
      workerTopologyRestartRequired: false,
      workerTopologyApply: 'unchanged'
    };
    try {
      const operator = String(req.headers['x-operator'] || 'dashboard').slice(0, 180);
      const payload = (req.body && typeof req.body === 'object')
        ? ((req.body.config && typeof req.body.config === 'object') ? req.body.config : req.body)
        : {};
      const applyNow = !!(req.body && req.body.applyNow === true);
      const requestedVirtusEngine = extractRequestedVirtusEngine(payload);
      const previousVirtusEngine = readDesiredVirtusEngine();
      let engineChanged = false;
      let renewReplanResult = null;
      let countryAlignResult = null;
      let countryAlignDeferred = null;
      let workerRamDivisorChanged = false;
      let previousWorkerRamDivisorGb = null;
      const hasConfigFields = hasServerConfigFields(payload);
      try {
        provisionAudit.append({
          ts: Date.now(),
          event: 'server_config_engine_input',
          by: operator,
          applyNowRequested: applyNow,
          requestedVirtusEngine: requestedVirtusEngine || null,
          payloadHasConfigFields: hasConfigFields,
          payloadKeys: Object.keys(payload || {}).slice(0, 30)
        });
      } catch {}
      if (hasConfigFields) {
        const previousCfg = (() => {
          try { return serverConfig.readServerConfigEffective({}); } catch { return null; }
        })();
        previousWorkerRamDivisorGb = Number(
          previousCfg && previousCfg.memory && previousCfg.memory.workerRamDivisorGb
        ) || 16;
        const previousTc = (previousCfg && previousCfg.terminalAccountCleanup) ? previousCfg.terminalAccountCleanup : null;
        const previousRenew = (previousCfg && previousCfg.marketplaceRenew) ? previousCfg.marketplaceRenew : null;
        const previousCountryId = String(
          (previousCfg && previousCfg.country && previousCfg.country.id) || 'br'
        ).trim().toLowerCase() || 'br';
        const wr = serverConfig.writeServerConfigAtomic({ payload, updatedBy: operator });
        if (!wr || wr.ok !== true) return res.json({ ok: false, error: wr && wr.error ? wr.error : 'write_failed', details: wr && wr.details ? wr.details : undefined });
        const nextWorkerRamDivisorGb = Number(
          wr.saved && wr.saved.memory && wr.saved.memory.workerRamDivisorGb
        ) || 16;
        workerRamDivisorChanged = nextWorkerRamDivisorGb !== previousWorkerRamDivisorGb;
        postWriteMeta = {
          configSaved: true,
          config: wr.saved || null,
          workerRamDivisorChanged,
          workerTopologyRestartRequired: workerRamDivisorChanged,
          workerTopologyApply: workerRamDivisorChanged ? 'next_index_restart' : 'unchanged'
        };
        try {
          const pack = (typeof serverConfig.readCountryPackEffective === 'function')
            ? serverConfig.readCountryPackEffective()
            : null;
          if (pack && pack.id && pack.timezone) {
            const perfis = (typeof fileStore.loadPerfisJson === 'function')
              ? (fileStore.loadPerfisJson() || [])
              : [];
            countryAlignResult = {
              ok: true,
              country: pack.id,
              timezone: pack.timezone,
              previousCountryId,
              queued: true,
              total: Array.isArray(perfis) ? perfis.length : 0,
              updated: 0,
              unchanged: 0,
              failed: 0,
              cityRemapped: 0,
              vehiclesPinned: 0,
              errors: [],
              applyCityNames: []
            };
            countryAlignDeferred = async () => {
              const countryGeo = require('./countryGeo.js');
              const countryChanged = String(previousCountryId || 'br') !== String(pack.id || 'br');
              const allowVehicles = countryGeo.allowsVehicles({ countryId: pack.id }) === true;
              const cityRemaps = [];
              const stats = {
                ok: true,
                country: pack.id,
                timezone: pack.timezone,
                previousCountryId,
                total: 0,
                updated: 0,
                unchanged: 0,
                failed: 0,
                cityRemapped: 0,
                vehiclesPinned: 0,
                errors: [],
                applyCityNames: []
              };
              for (const row of (Array.isArray(perfis) ? perfis : [])) {
                const nome = String(row && row.nome || '').trim();
                if (!nome) continue;
                stats.total += 1;
                try {
                  const cur = await manifestStore.read(nome);
                  const anti = (cur && cur.antiDetect && typeof cur.antiDetect === 'object') ? cur.antiDetect : {};
                  const langs = Array.isArray(anti.navigatorLanguages) ? anti.navigatorLanguages : [];
                  const langsSame = langs.length === pack.navigatorLanguages.length
                    && langs.every((v, i) => String(v || '') === String(pack.navigatorLanguages[i] || ''));
                  const localeSame = cur?.pcIdentitySource || (
                    String(anti.country || '') === pack.id &&
                    String(anti.timezone || '') === pack.timezone &&
                    String(anti.navigatorLanguage || '') === pack.navigatorLanguage &&
                    String(anti.acceptLanguage || '') === pack.acceptLanguage &&
                    langsSame
                  );
                  const curCidade = String((cur && cur.cidade) || row.cidade || '').trim();
                  let nextCidade = curCidade;
                  const knownCity = countryGeo.isKnownCity(curCidade, { countryId: pack.id });
                  if (!knownCity && (pack.id === 'us' || countryChanged)) {
                    const working = countryGeo.listWorkingCitiesFromPersistedConfig({ countryId: pack.id });
                    const picked = countryGeo.pickLeastUsedFromList(working, {
                      perfis,
                      extraTaken: cityRemaps
                    });
                    if (picked) {
                      nextCidade = picked;
                      cityRemaps.push({ nome, cidade: picked });
                    }
                  } else if (knownCity) {
                    nextCidade = countryGeo.findCanonicalCity(curCidade, { countryId: pack.id }) || curCidade;
                  }
                  const extrasIn = Array.isArray(cur && cur.cidadesExtras) ? cur.cidadesExtras : [];
                  const extrasOut = extrasIn
                    .map((c) => String(c || '').trim())
                    .filter(Boolean)
                    .filter((c, i, arr) => (
                      arr.findIndex((x) => String(x).toLocaleLowerCase('pt-BR') === String(c).toLocaleLowerCase('pt-BR')) === i
                    ))
                    .filter((c) => (
                      c !== nextCidade &&
                      countryGeo.isKnownCity(c, { countryId: pack.id })
                    ));
                  const extrasSame = extrasIn.length === extrasOut.length
                    && extrasIn.every((c, i) => String(c || '') === String(extrasOut[i] || ''));
                  const curMode = String((cur && cur.robeMode) || 'itens').toLowerCase();
                  const nextMode = (!allowVehicles && curMode === 'veiculos') ? 'itens' : (curMode === 'veiculos' ? 'veiculos' : 'itens');
                  const citySame = nextCidade === curCidade;
                  const modeSame = nextMode === curMode;
                  if (localeSame && citySame && extrasSame && modeSame) {
                    stats.unchanged += 1;
                    continue;
                  }
                  if (!citySame) stats.cityRemapped += 1;
                  if (!modeSame) stats.vehiclesPinned += 1;
                  if (!citySame) stats.applyCityNames.push(nome);
                  await manifestStore.update(nome, (man) => {
                    const next = Object.assign({}, man || {});
                    next.cidade = nextCidade;
                    next.robeMode = nextMode;
                    next.cidadesExtras = extrasOut.slice();
                    if (!next.pcIdentitySource) next.antiDetect = Object.assign({}, next.antiDetect || {}, {
                      country: pack.id,
                      timezone: pack.timezone,
                      navigatorLanguage: pack.navigatorLanguage,
                      navigatorLanguages: pack.navigatorLanguages.slice(),
                      acceptLanguage: pack.acceptLanguage,
                      countryAlignedAt: Date.now()
                    });
                    return next;
                  });
                  stats.updated += 1;
                } catch (eAlign) {
                  stats.failed += 1;
                  if (stats.errors.length < 20) {
                    stats.errors.push({
                      nome,
                      error: String((eAlign && eAlign.message) || eAlign || 'align_failed').slice(0, 180)
                    });
                  }
                }
              }
              if (cityRemaps.length) {
                try {
                  fileStore.withPerfisFileLockUpdate((arr) => {
                    const next = Array.isArray(arr) ? arr.slice() : [];
                    const byNome = new Map(cityRemaps.map((r) => [r.nome, r.cidade]));
                    for (let i = 0; i < next.length; i++) {
                      const n = String(next[i] && next[i].nome || '').trim();
                      if (!n || !byNome.has(n)) continue;
                      next[i] = Object.assign({}, next[i], { cidade: byNome.get(n) });
                    }
                    return next;
                  }, { caller: 'api_perfis_country_city_align', reason: `country:${pack.id}` });
                } catch {}
              }
              try {
                provisionAudit.append({
                  ts: Date.now(),
                  event: 'server_config_country_aligned',
                  by: operator,
                  country: pack.id,
                  timezone: pack.timezone,
                  previousCountryId,
                  total: stats.total,
                  updated: stats.updated,
                  unchanged: stats.unchanged,
                  failed: stats.failed
                });
              } catch {}
              return stats;
            };
          }
        } catch (eCountry) {
          countryAlignResult = {
            ok: false,
            error: String((eCountry && eCountry.message) || eCountry || 'country_align_failed')
          };
          try {
            logger.warn('[SERVER_CONFIG] falha ao alinhar país nas contas', {
              error: (eCountry && eCountry.message) || String(eCountry)
            });
          } catch {}
        }
        try {
          const nextTc = (wr.saved && wr.saved.terminalAccountCleanup)
            ? wr.saved.terminalAccountCleanup
            : null;
          if (
            nextTc &&
            typeof terminalAccountCleanupScheduler.terminalAccountCleanupConfigChanged === 'function' &&
            terminalAccountCleanupScheduler.terminalAccountCleanupConfigChanged(previousTc, nextTc)
          ) {
            terminalAccountCleanupScheduler.resetOnOperatorConfigChange({
              by: operator,
              reason: 'ui_server_config_save',
              previousTc,
              nextTc
            });
          }
        } catch (eReset) {
          try {
            logger.warn('[SERVER_CONFIG] falha ao resetar claim limpeza ban/captcha', {
              error: (eReset && eReset.message) || String(eReset)
            });
          } catch {}
        }
        try {
          const nextRenew = (wr.saved && wr.saved.marketplaceRenew) ? wr.saved.marketplaceRenew : null;
          if (nextRenew && marketplaceRenewConfigChanged(previousRenew, nextRenew)) {
            renewReplanResult = { ok: true, queued: true, reason: 'ui_server_config_save' };
            try {
              provisionAudit.append({
                ts: Date.now(),
                event: 'marketplace_renew_config_changed',
                by: operator,
                previous: previousRenew || null,
                next: nextRenew
              });
            } catch {}
          }
        } catch (eRenew) {
          try {
            logger.warn('[SERVER_CONFIG] falha ao replanejar renovação marketplace', {
              error: (eRenew && eRenew.message) || String(eRenew)
            });
          } catch {}
        }
      } else if (!requestedVirtusEngine) {
        return res.json({ ok: false, error: 'payload_sem_campos_reconhecidos' });
      }
      if (requestedVirtusEngine) {
        let desiredOk = false;
        try {
          await fileStore.withDesiredFileLockUpdate((desired) => {
            desired = (desired && typeof desired === 'object') ? desired : {};
            desired._autoMode = (desired._autoMode && typeof desired._autoMode === 'object') ? desired._autoMode : {};
            desired.autoMode = (desired.autoMode && typeof desired.autoMode === 'object') ? desired.autoMode : {};
            desired._autoMode.engine = requestedVirtusEngine;
            desired.autoMode.engine = requestedVirtusEngine;
            desired.engine = requestedVirtusEngine;
            return desired;
          });
          desiredOk = true;
        } catch (e) {
          logger.warn('[SERVER_CONFIG] falha ao persistir engine no desired.json', {
            requestedVirtusEngine,
            error: (e && e.message) || String(e)
          });
        }
        if (!desiredOk) {
          return res.json({
            ok: false,
            error: 'virtus_engine_persist_failed',
            ...postWriteMeta,
            config: postWriteMeta.config
              ? { ...postWriteMeta.config, virtusEngine: previousVirtusEngine || 'delta' }
              : null
          });
        }
        engineChanged = requestedVirtusEngine !== previousVirtusEngine;
        try {
          provisionAudit.append({
            ts: Date.now(),
            event: 'server_config_engine_persist',
            by: operator,
            requestedVirtusEngine,
            desiredOk,
            previousVirtusEngine: previousVirtusEngine || null,
            engineChanged
          });
        } catch {}
      }
      const totalMemMB = serverConfig.getTotalMemMB();
      const effective = serverConfig.readServerConfigEffective({ totalMemMB });
      const virtusEngine = readDesiredVirtusEngine();
      const effectiveWithVirtusEngine = { ...effective, virtusEngine };
      postWriteMeta.config = effectiveWithVirtusEngine;
      const shouldEngineRollover = !!(engineChanged || (applyNow && requestedVirtusEngine));
      try {
        provisionAudit.append({
          ts: Date.now(),
          event: 'server_config_updated',
          by: operator,
          source: effective.source,
          virtusEngine,
          capacityMode: effective && effective.capacity ? effective.capacity.mode : null,
          maxAccountsEffective: effective && effective.capacity ? effective.capacity.maxAccountsEffective : null,
          workerRamDivisorGb: effective && effective.memory ? effective.memory.workerRamDivisorGb : null,
          previousWorkerRamDivisorGb,
          workerRamDivisorChanged,
          workerTopologyApply: workerRamDivisorChanged ? 'next_index_restart' : 'unchanged',
          applyNowRequested: applyNow,
          country: effective && effective.country ? effective.country.id : null,
          timezone: effective && effective.country ? effective.country.timezone : null
        });
      } catch {}
      const tryWarmupV2 = async () => {
        try {
          if (!workerClient || typeof workerClient.sendWorkerCommand !== 'function') return null;
          if (!effective || !effective.robe || !['v2_auto', 'v3_pmg', 'v4_bairros', 'v5_accounts'].includes(String(effective.robe.workMode || ''))) return null;
          // V3/V4: cria pastas p/m/g imediatamente ao salvar (mesmo sem worker).
          if (String(effective.robe.workMode) === 'v3_pmg' || String(effective.robe.workMode) === 'v4_bairros' || String(effective.robe.workMode) === 'v5_accounts') {
            try {
              const fotosMod = require('./fotos.js');
              if (fotosMod && typeof fotosMod.ensurePmgDirs === 'function') {
                const ensured = fotosMod.ensurePmgDirs();
                try {
                  logger.info('[API][server-config] ensurePmgDirs on v3 save', {
                    created: (ensured && ensured.created) || [],
                    ok: !!(ensured && ensured.ok),
                    baseDir: ensured && ensured.baseDir
                  });
                } catch {}
              }
            } catch (eEns) {
              try { logger.warn('[API][server-config] ensurePmgDirs failed', { error: (eEns && eEns.message) || String(eEns) }); } catch {}
            }
          }
          return await workerClient.sendWorkerCommand('robe-v2-warmup', {
            reason: 'server_config_saved',
            force: true
          }, { timeoutMs: 20000 });
        } catch (e) {
          return { ok: false, error: 'robe_v2_warmup_failed', details: (e && e.message) || String(e) };
        }
      };
      const tryEngineRollover = async () => {
        try {
          if (!shouldEngineRollover) return null;
          if (!workerClient || typeof workerClient.sendWorkerCommand !== 'function') {
            return { ok: false, error: 'worker_client_unavailable', skipped: true, reason: 'engine_changed_but_worker_unavailable' };
          }
          const targetEngine = requestedVirtusEngine || virtusEngine;
          return await workerClient.sendWorkerCommand('virtus-engine-rollover', {
            desiredEngine: targetEngine,
            operator,
            reason: engineChanged ? 'server_config_engine_changed' : 'server_config_apply_now_engine_reconcile'
          }, { timeoutMs: 240000 });
        } catch (e) {
          return { ok: false, error: 'engine_rollover_failed', details: (e && e.message) || String(e) };
        }
      };

      const finish = async (result) => {
        res.json({
          ok: true,
          ...postWriteMeta,
          config: effectiveWithVirtusEngine,
          applyNowResult: result || (applyNow ? { ok: true, queued: true } : null),
          renewReplanResult: renewReplanResult || null,
          countryAlignResult: countryAlignResult || null,
          robeV2WarmupResult: { queued: true },
          engineRolloverResult: shouldEngineRollover ? { queued: true } : null,
          sidecarQueued: true
        });
        setImmediate(() => {
          Promise.resolve()
            .then(async () => {
              let countryAlignFinal = countryAlignResult || null;
              if (countryAlignDeferred) {
                try {
                  countryAlignFinal = await countryAlignDeferred();
                } catch (eAlignDeferred) {
                  countryAlignFinal = {
                    ok: false,
                    error: String((eAlignDeferred && eAlignDeferred.message) || eAlignDeferred || 'country_align_deferred_failed')
                  };
                  try {
                    logger.warn('[SERVER_CONFIG] falha no alinhamento assíncrono de país', {
                      error: (eAlignDeferred && eAlignDeferred.message) || String(eAlignDeferred)
                    });
                  } catch {}
                }
              }
              if (renewReplanResult && renewReplanResult.queued === true) {
                try {
                  if (workerClient && typeof workerClient.sendWorkerCommand === 'function') {
                    await workerClient.sendWorkerCommand('renew-replan-all', {
                      reason: 'ui_server_config_save',
                      operator
                    }, { timeoutMs: 180000 });
                  }
                } catch {}
              }
              try { await tryWarmupV2(); } catch {}
              try { await tryEngineRollover(); } catch {}
              try {
                if (workerClient && typeof workerClient.sendWorkerCommand === 'function') {
                  await workerClient.sendWorkerCommand('apply-country', {
                    operator,
                    reason: 'ui_server_config_save'
                  }, { timeoutMs: 60000 });
                }
              } catch {}
              try {
                const countryChanged = countryAlignFinal
                  && String(countryAlignFinal.previousCountryId || '') !== String(countryAlignFinal.country || '');
                if (countryChanged && workerClient && typeof workerClient.sendWorkerCommand === 'function') {
                  await workerClient.sendWorkerCommand('robe-replan-all', {
                    reason: 'country_changed',
                    operator
                  }, { timeoutMs: 180000 });
                }
              } catch {}
              try {
                const names = (countryAlignFinal && Array.isArray(countryAlignFinal.applyCityNames))
                  ? countryAlignFinal.applyCityNames
                  : [];
                for (const nomeApply of names) {
                  if (!nomeApply) continue;
                  try {
                    await workerClient.sendWorkerCommand('apply-city', { nome: nomeApply }, { timeoutMs: 12000 });
                  } catch {}
                }
              } catch {}
              if (applyNow) {
                try {
                  if (workerClient && typeof workerClient.sendWorkerCommand === 'function') {
                    await workerClient.sendWorkerCommand('robe-replan-all', {
                      reason: 'server_config_apply_now',
                      operator
                    }, { timeoutMs: 180000 });
                  }
                } catch {}
              }
              try {
                const ctPush = require('./serverConfigCtPush.js');
                if (ctPush && typeof ctPush.requestPush === 'function') {
                  ctPush.requestPush('ui_server_config_save');
                }
              } catch {}
              try {
                if (typeof global.__serverEventBridgeTick === 'function') {
                  global.__serverEventBridgeTick('config_save').catch(() => {});
                }
              } catch {}
            })
            .catch(() => {});
        });
      };
      return finish(null);
    } catch (e) {
      return res.json({ ok: false, error: (e && e.message) || String(e), ...postWriteMeta });
    }
  });

  app.post('/api/server-config/apply-now', async (req, res) => {
    try {
      if (!workerClient || typeof workerClient.sendWorkerCommand !== 'function') {
        return res.json({ ok: false, error: 'worker_client_unavailable' });
      }
      const operator = String(req.headers['x-operator'] || 'dashboard').slice(0, 180);
      const r = await workerClient.sendWorkerCommand('robe-replan-all', {
        reason: 'manual_apply_now',
        operator
      }, { timeoutMs: 180000 });
      let engineRolloverResult = null;
      try {
        const targetEngine = readDesiredVirtusEngine();
        engineRolloverResult = await workerClient.sendWorkerCommand('virtus-engine-rollover', {
          desiredEngine: targetEngine,
          operator,
          reason: 'manual_apply_now_engine_reconcile'
        }, { timeoutMs: 240000 });
      } catch (e) {
        engineRolloverResult = { ok: false, error: 'engine_rollover_failed', details: (e && e.message) || String(e) };
      }
      return res.json({ ok: true, result: r || null, engineRolloverResult });
    } catch (e) {
      return res.json({ ok: false, error: (e && e.message) || String(e) });
    }
  });

  app.get('/api/network-rotation/state', (req, res) => {
    try {
      return res.json({ ok: true, state: networkRotation.getStateSnapshot() });
    } catch (e) {
      return res.json({ ok: false, error: (e && e.message) || String(e) });
    }
  });

  app.post('/api/network-rotation/trigger-now', async (req, res) => {
    try {
      const reason = String((req.body && req.body.reason) || req.headers['x-operator'] || 'dashboard_manual').slice(0, 120);
      const showBrowser = (req.body && typeof req.body.showBrowser === 'boolean') ? req.body.showBrowser : true;
      const r = await networkRotation.triggerNow(reason, { showBrowser: showBrowser === true });
      return res.json(r);
    } catch (e) {
      return res.json({ ok: false, error: (e && e.message) || String(e) });
    }
  });

  app.post('/api/network-rotation/pause-runtime', async (req, res) => {
    try {
      if (!workerClient || typeof workerClient.sendWorkerCommand !== 'function') {
        return res.json({ ok: false, error: 'worker_client_unavailable' });
      }
      const reason = String((req.body && req.body.reason) || req.headers['x-operator'] || 'network_rotation').slice(0, 120);
      const r = await workerClient.sendWorkerCommand('network-rotation-pause-runtime', { reason }, { timeoutMs: 180000 });
      return res.json(r || { ok: false, error: 'pause_runtime_failed' });
    } catch (e) {
      return res.json({ ok: false, error: (e && e.message) || String(e) });
    }
  });

  app.post('/api/network-rotation/resume-runtime', async (req, res) => {
    try {
      if (!workerClient || typeof workerClient.sendWorkerCommand !== 'function') {
        return res.json({ ok: false, error: 'worker_client_unavailable' });
      }
      const pausedNames = Array.isArray(req.body && req.body.pausedNames) ? req.body.pausedNames : [];
      const r = await workerClient.sendWorkerCommand('network-rotation-resume-runtime', { pausedNames }, { timeoutMs: 180000 });
      return res.json(r || { ok: false, error: 'resume_runtime_failed' });
    } catch (e) {
      return res.json({ ok: false, error: (e && e.message) || String(e) });
    }
  });

  // ===== PASSO 2 — Adicionar endpoint GET /api/perfis/:nome/manifest =====
  // GET /api/perfis/:nome/manifest — devolve manifest.json do perfil
  app.get('/api/perfis/:nome/manifest', async (req, res) => {
    const nome = req.params.nome;
    if (!nome) return res.json({ ok: false, error: 'nome ausente' });
    try { assertPerfilExists(fileStore, nome); } catch(e) {
      return res.json({ ok:false, error:e.message });
    }
    try {
      const man = await manifestStore.read(nome);
      res.json({ ok: true, manifest: man });
    } catch (e) {
      res.json({ ok: false, error: (e && e.message) || String(e) });
    }
  });

  // Criar perfil (POST) { cidade, cookies, login?, password? }
  app.post('/api/perfis', async (req, res) => {
    logger.info('POST /api/perfis chamada', {});
    try {
      // Segurança enterprise: criação local manual está desativada.
      // Perfis só podem ser criados via Estoque (stock_provision).
      // Enterprise: permite operador com batchId (ex.: stock_provision:<uuid>) para integrar com lock owner.
      const op = String(req.headers['x-operator'] || '').trim();
      if (!op || !op.toLowerCase().startsWith('stock_provision')) {
        return res.json({ ok: false, error: 'criar_perfil_somente_estoque' });
      }

      const { cidade: cidadeIn, cookies, login, password, stockAccountId, uaPresetId, accountFp, antiDetect, twoFa, recoveryEmail } = req.body || {};
      if (!cookies) {
        logger.warn('Tentativa de criação de perfil sem cookies', { cidadeHint: cidadeIn || null });
        return res.json({ ok: false, error: 'Cookies obrigatórios.' });
      }
      const countryGeo = require('./countryGeo.js');
      const cityResolved = countryGeo.resolveCityForNewAccount(cidadeIn, {
        perfis: (typeof fileStore.loadPerfisJson === 'function') ? (fileStore.loadPerfisJson() || []) : []
      });
      if (!cityResolved || cityResolved.ok !== true || !cityResolved.cidade) {
        return res.json({
          ok: false,
          error: (cityResolved && cityResolved.error) || 'servidor_sem_cidades_de_trabalho',
          country: cityResolved && cityResolved.country ? cityResolved.country : null,
          from: cidadeIn ? String(cidadeIn).trim() : null
        });
      }
      const cidade = cityResolved.cidade;

      // Memória livre (warning only)
      /*
      try {
        const osmod = require('os');
        const freeMB = Math.floor(osmod.freemem() / (1024*1024));
        const minMB = parseInt(process.env.MIN_FREE_RAM_MB || '1536', 10);
        if (freeMB < minMB) {
          console.warn(`[CRIAR-PERFIL] AVISO: Memória livre ${freeMB} MB abaixo de ${minMB} MB. A criação seguirá mesmo assim.`);
        }
      } catch {}
      */

      if (!fileStore.existsDir(fileStore.perfisDir)) fs.mkdirSync(fileStore.perfisDir, { recursive: true });

      let nome = require('./utils').slugify(cidade) + '-' + Date.now();
      while (fileStore.existsDir(path.join(fileStore.perfisDir, nome))) nome += Math.floor(Math.random() * 100);

      // Preset morto não herda a coorte antiga: ela era de outra tela.
      // Coorte fora da lista também não entra. O Chrome cria uma coorte da tela nova.
      let preset = null;
      try { preset = fileStore.getUaPresetById(uaPresetId); } catch {}
      const ident = require('./browser.js').resolveProvisionIdentity({
        uaPresetId,
        antiDetect,
        lookupPreset: () => preset
      });
      let identityGenerated = !!ident.identityGenerated;
      const keptAnti = ident.keptAnti;
      if (!preset) preset = fileStore.pickUaPreset() || {};
      const importedPc = require('./importedPcIdentity').fromImport({ accountFp, antiDetect, uaPresetId, preset });
      if (importedPc) identityGenerated = false;

      const cookiesArr = require('./utils').normalizeCookies(cookies);
      if (
        !cookiesArr.length ||
        !cookiesArr.find(c => c.name === 'c_user') ||
        !cookiesArr.find(c => c.name === 'xs')
      ) {
        logger.warn('Tentativa de criação de perfil com cookies inválidos', { cidade });
        return res.json({ ok: false, error: 'Cookies inválidos ou ausentes: precisa de c_user e xs!' });
      }
      const cUser = String((cookiesArr.find(c => c && c.name === 'c_user') || {}).value || '').trim();
      const stockAccountIdNum = Number(stockAccountId || 0) || 0;
      if (!cUser) {
        return res.json({ ok: false, error: 'Cookies inválidos: c_user ausente.' });
      }

      // Checagem de coordenadas no arquivo do país. EUA sem coords = recusa.
      let geoCreate = null;
      try {
        geoCreate = countryGeo.getCoords(cidade);
        if (!geoCreate || !geoCreate.latitude || !geoCreate.longitude) {
          logger.warn('Cidade sem coordenadas no catálogo do país', { cidade, country: cityResolved.country });
          return res.json({ ok: false, error: 'cidade_sem_coordenadas', cidade, country: cityResolved.country || null });
        }
      } catch (e) {
        logger.error('Erro durante checagem de coordenadas', { cidade, error: e && e.message }, e);
      }

      // userDataDir dentro do User Data do Chrome
      const chromeRoot = resolveChromeUserDataRoot();
      const userDataDir = path.join(chromeRoot, 'Conveniente', nome);
      try { fs.mkdirSync(userDataDir, { recursive: true }); } catch (e) {
        logger.error('Falha ao criar userDataDir externo', { nome, userDataDir, error: e && e.message }, e);
      }
      try { require('./browser.js').ensureRobeProfile(nome); } catch (e) {
        logger.warn('Falha ao criar pasta do Robe', { nome, error: (e && e.message) || String(e) });
      }

      const perfilObj = {
        nome, cidade,
        uaPresetId: preset.id || 'default',
        uaString: preset.uaString,
        uaCh: preset.uaCh || {},
        fp: {
          viewport: preset.viewport || { width: 1366, height: 768 },
          dpr: preset.dpr || 1,
          hardwareConcurrency: preset.hardwareConcurrency || 4
        },
        ...(importedPc || {}),
        cookies: cookiesArr,
        stockAccountId: stockAccountIdNum || null,
        antiDetect: importedPc ? importedPc.antiDetect : (keptAnti || null),
        twoFa: twoFa ? String(twoFa).trim() : null,
        recoveryEmail: recoveryEmail ? String(recoveryEmail).trim() : null,
        robeCooldownUntil: 0,
        configuredAt: null,
        userDataDir, // <- AGORA dentro do User Data do Chrome
        createdAt: Date.now()
      };

      // Atualiza perfis.json (serializado e atômico; evita corrida em cluster)
      const capacityEffective = (() => {
        try { return serverConfig.readServerConfigEffective({ totalMemMB: serverConfig.getTotalMemMB() }); } catch { return null; }
      })();
      const capacityMax = Math.max(1, Number(capacityEffective && capacityEffective.capacity && capacityEffective.capacity.maxAccountsEffective || 0) || 1);
      const existingCityOf = (profileName) => {
        const n = String(profileName || '').trim();
        if (!n) return null;
        try {
          const arr = (typeof fileStore.loadPerfisJson === 'function') ? (fileStore.loadPerfisJson() || []) : [];
          const hit = (Array.isArray(arr) ? arr : []).find((p) => p && String(p.nome || '').trim() === n);
          const c = String((hit && hit.cidade) || '').trim();
          return c || null;
        } catch {
          return null;
        }
      };
      const wr = fileStore.withPerfisFileLockUpdate((arr) => {
        const next = Array.isArray(arr) ? arr.slice() : [];
        if (next.length >= capacityMax) {
          throw new Error(`capacity_limit_reached:${next.length}/${capacityMax}`);
        }
        const extractCUser = (p) => {
          try {
            const list = Array.isArray(p && p.cookies) ? p.cookies : [];
            const v = list.find(x => x && x.name === 'c_user');
            return String((v && v.value) || '').trim();
          } catch {
            return '';
          }
        };
        const dupeByCUser = next.find(p => p && extractCUser(p) === cUser);
        if (dupeByCUser) {
          throw new Error(`duplicate_c_user:${String(dupeByCUser.nome || '').trim() || 'unknown'}`);
        }
        if (stockAccountIdNum > 0) {
          const dupeByStockId = next.find(p => (Number(p && p.stockAccountId || 0) || 0) === stockAccountIdNum);
          if (dupeByStockId) {
            throw new Error(`duplicate_stockAccountId:${String(dupeByStockId.nome || '').trim() || 'unknown'}`);
          }
        }
        if (next.find(p => p && p.nome === nome)) {
          throw new Error('duplicate_profile_name');
        }
        next.push(perfilObj);
        return next;
      }, { caller: 'api_perfis_create', reason: `create:${nome}` });
      if (!wr || wr.ok === false) {
        const e = String((wr && wr.error) ? wr.error : '');
        if (e.startsWith('capacity_limit_reached:')) {
          return res.json({ ok: false, error: 'capacity_limit_reached', details: e.slice('capacity_limit_reached:'.length) || null });
        }
        if (e.startsWith('duplicate_c_user:')) {
          const existingProfile = e.slice('duplicate_c_user:'.length) || null;
          return res.json({
            ok: false,
            error: 'duplicate_c_user',
            existingProfile,
            cidade: existingCityOf(existingProfile)
          });
        }
        if (e.startsWith('duplicate_stockAccountId:')) {
          const existingProfile = e.slice('duplicate_stockAccountId:'.length) || null;
          return res.json({
            ok: false,
            error: 'duplicate_stockAccountId',
            existingProfile,
            cidade: existingCityOf(existingProfile)
          });
        }
        return res.json({ ok: false, error: (wr && wr.error) ? String(wr.error) : 'perfis_write_failed' });
      }

      // Registro redundante militar (sem secrets): dados/perfis/<nome>/perfil.json
      // Importante: este registro permite rebuild/forense caso perfis.json fique indisponível.
      try { fileStore.writePerfilRecord && fileStore.writePerfilRecord(perfilObj, { caller: 'api_perfis_create' }); } catch {}

      // Grava manifest.json SOMENTE no userDataDir externo
      // Ultra enterprise: gravar credenciais no manifest para permitir fluxo automático
      // "cookies -> login+senha" (sem clique manual), mas NÃO devolver password na resposta.
      const manifestObj = { ...perfilObj };
      try {
        const l = String(login || '').trim();
        const p = String(password || '').trim();
        if (l) manifestObj.login = l;
        if (p) manifestObj.password = p;
        const sid = Number(stockAccountId || 0) || 0;
        if (sid) manifestObj.stockAccountId = sid;
      } catch {}
      const manifestPath = path.join(userDataDir, 'manifest.json');
      if (!fileStore.writeJsonAtomic(manifestPath, manifestObj)) {
        return res.json({ ok: false, error: 'manifest_write_failed' });
      }

      // desired.json default (não liga nada) - ATOMICIDADE GARANTIDA PELO LOCK!
      // ATENÇÃO: Toda alteração de desired.json DEVE ser feita por await fileStore.patchDesired para garantir atomicidade! Não manipule desired manualmente.
      await fileStore.withDesiredFileLockUpdate(desired => {
        desired.perfis = desired.perfis || {};
        desired.perfis[nome] = { ...(desired.perfis[nome] || {}), active: false, virtus: 'off', provisioningPending: true };
        return desired;
      });

      // Cadastro já está no disco. Grow/assign não pode segurar a próxima conta.
      // activate/ensureAssigned espera a mesma fila se o Worker ainda não nasceu.
      try {
        if (workerClient && typeof workerClient.rebalance === 'function') {
          setImmediate(() => {
            Promise.resolve()
              .then(() => workerClient.rebalance('api_perfis_create:' + nome))
              .catch((eGrow) => {
                try {
                  logger.warn('[API][perfis] grow após criar perfil falhou', {
                    nome,
                    error: (eGrow && eGrow.message) || String(eGrow)
                  });
                } catch {}
              });
          });
        }
      } catch {}

      logger.info('Perfil criado com sucesso', {
        nome,
        cidade,
        country: cityResolved.country || null,
        fromHint: cityResolved.from || null,
        ignoredHint: cityResolved.ignoredHint === true,
        workingPool: Array.isArray(cityResolved.pool) ? cityResolved.pool : []
      });
      res.json({
        ok: true,
        perfil: Object.assign({}, perfilObj, { identityGenerated }),
        cidade,
        cityAssignedByServer: true,
        country: cityResolved.country || null,
        fromHint: cityResolved.from || null,
        ignoredHint: cityResolved.ignoredHint === true,
        clusterGrowQueued: true
      });
    } catch (e) {
      logger.error('Erro fatal na rota criação de perfil', { rota: '/api/perfis', cidade: req.body && req.body.cidade, error: e && e.message }, e);
      res.json({ ok: false, error: e && e.message || String(e) });
    }
  });

  // Ativar perfil (declarativo: reconciliador faz a abertura)
  app.post('/api/perfis/:nome/activate', async (req, res) => {
    const nome = req.params.nome;
    logger.info('POST /api/perfis/:nome/activate chamada', { nome });
    // Ultra enterprise: se UI não mandar x-operator, tratar como manual (para pós-probe/identidade).
    const opRaw = String(req.headers['x-operator'] || 'unknown');
    const op = (!opRaw || opRaw === 'unknown') ? 'ui' : opRaw;
    if (!nome) return res.json({ ok: false, error: 'nome ausente' });
    try { assertPerfilExists(fileStore, nome); } catch(e) { 
      logger.warn('Ativação de perfil inexistente ou inválido', { nome, error: e && e.message });
      return res.json({ ok:false, error:e.message }); 
    }
    await issues.append(nome, 'admin_activate_request', `by=${op}`);

    // BLOQUEIO de ativação por limit_posting
    // --- PATCH CIRÚRGICO: BLOCO REMOVIDO CONFORME INSTRUÇÃO ---

    try { 
      await fileStore.withDesiredFileLockUpdate(desired => {
        desired._cellsStopped = false;
        try { fileStore.clearBootStartClosedOnOpen(desired, op); } catch {}
        desired.perfis = desired.perfis || {};
        desired.perfis[nome] = { ...(desired.perfis[nome] || {}), active: true };
        return desired;
      }, { resumeCells: true });
    } catch (e) {
      logger.error('Erro ao patchDesired para ativação', { nome, rota: '/api/perfis/:nome/activate', error: e && e.message }, e);
    }
    try { await resumeCellsForHuman(workerClient, 'activate:' + String(nome || '').slice(0, 40)); } catch {}
    const sleepMs = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(ms) || 0)));
    const isTransientActivateError = (msg) => {
      const m = String(msg || '').toLowerCase();
      return (
        m.includes('timeout') ||
        m.includes('already_opening') ||
        m.includes('gateway_proxy_required:missing_slot_assignment') ||
        m.includes('gateway_proxy_required:assigned_slot_unavailable') ||
        m.includes('gateway_geo_required:missing_slot_geo') ||
        m.includes('gateway_geo_required:missing_slot_assignment') ||
        m.includes('gateway_geo_required:assigned_slot_unavailable') ||
        m.includes('supervisor_denied:cooldown') ||
        m.includes('supervisor_denied:slots') ||
        m.includes('supervisor_denied:ram_low') ||
        m.includes('supervisor_denied:maintenance_provision') ||
        m.includes('maintenance_provision') ||
        m.includes('supervisor_unreachable')
      );
    };
    const activateRetries = [0, 1200, 2200, 3500, 5000];
    let r = null;
    for (let attempt = 0; attempt < activateRetries.length; attempt++) {
      if (attempt > 0) await sleepMs(activateRetries[attempt]);
      r = await workerClient.sendWorkerCommand('activate', { nome, operator: op }, { timeoutMs: /^stock_provision/i.test(String(op||'')) || require('./serverConfig').readServerConfigEffective().virtus?.proxyEnabled===true ? 25*60*1000 : 60000 }).catch(e => {
        logger.error('Erro ao enviar comando activate para worker', { nome, rota: '/api/perfis/:nome/activate', attempt: attempt + 1, error: e && e.message }, e);
        return { ok: false, error: (e && e.message) ? String(e.message) : 'activate_failed' };
      });
      if (r && r.ok === true) break;
      const errNow = (r && r.error) ? String(r.error) : 'activate_failed';
      if (!isTransientActivateError(errNow)) break;
      logger.warn('Ativação com erro transitório; retryando', { nome, attempt: attempt + 1, error: errNow });
    }
    if (!r || r.ok !== true) {
      const activateErr = (r && r.error) || 'activate_failed';
      if (/kill_guard_until/i.test(String(activateErr))) {
        logger.warn('Ativação transitória bloqueada por kill_guard_until', { nome, error: activateErr });
      } else {
        logger.error('Falha ao ativar perfil', { nome, error: activateErr });
      }
      return res.json({ ok: false, error: activateErr });
    }
    logger.info('Perfil ativado por API', { nome });
    return res.json({ ok: true });
  });

  // Desativar perfil (declarativo: reconciliador faz o fechamento)
  app.post('/api/perfis/:nome/deactivate', async (req, res) => {
    const nome = req.params.nome;
    logger.info('POST /api/perfis/:nome/deactivate chamada', { nome });
    const opRaw = String(req.headers['x-operator'] || '').trim();
    const op = opRaw || 'system_delete_perfis';
    if (!nome) return res.json({ ok: false, error: 'nome ausente' });
    try { assertPerfilExists(fileStore, nome); } catch(e) {
      logger.warn('Tentativa de desativar perfil inexistente ou inválido', { nome, error: e && e.message });
      return res.json({ ok:false, error:e.message }); 
    }
    await issues.append(nome, 'admin_deactivate_request', `by=${op}`);

    // Hardening: permitir "preserveDesired" para o fluxo stock_provision (sem desligar desired.active),
    // para que o servidor possa liberar RAM temporariamente sem alterar o estado declarativo do usuário.
    const reqPolicy = String(req?.body?.policy || '').trim() || null; // ex.: 'preserveDesired'
    const reqReason = String(req?.body?.reason || '').trim() || null;
    const opNorm = String(op || '').toLowerCase();
    const allowPolicy = !!(opNorm.startsWith('stock_provision') || opNorm.startsWith('gateway_recycle'));
    const policy = (allowPolicy && reqPolicy) ? reqPolicy : null;
    const reason = (allowPolicy && reqReason) ? reqReason : 'admin';

    // Default (admin): desativa declarativo (active:false, virtus:off, humanHold:false).
    // Espelha Abrir/Abrir todos (que já zeram humanHold): Fechar = morto e limpo.
    // preserveDesired (stock_provision): NÃO altera desired; apenas fecha runtime via worker.
    if (policy !== 'preserveDesired') {
      try {
        await fileStore.withDesiredFileLockUpdate(desired => {
          desired.perfis = desired.perfis || {};
          desired.perfis[nome] = {
            ...(desired.perfis[nome] || {}),
            active: false,
            virtus: 'off',
            humanHold: false
          };
          return desired;
        });
      } catch (e) {
        logger.error('Erro ao patchDesired durante desativação', { nome, rota: '/api/perfis/:nome/deactivate', error: e && e.message }, e);
      }
    }
    // Chama worker para desativar imediatamente e propaga resultado real para o frontend
    try {
      const resp = await workerClient.sendWorkerCommand('deactivate', { nome, reason, policy }, { timeoutMs: 60000 });
      if (!resp || resp.ok !== true) {
        logger.error('Falha ao desativar perfil (worker respondeu NOK)', { nome, resp });
        return res.json({ ok: false, error: (resp && resp.error) || 'deactivate_failed' });
      }
      logger.info('Perfil desativado por API', { nome });
      return res.json({ ok: true });
    } catch (e) {
      logger.error('Erro ao enviar comando deactivate ao worker', { nome, rota: '/api/perfis/:nome/deactivate', error: e && e.message }, e);
      return res.json({ ok: false, error: (e && e.message) || 'deactivate_failed' });
    }
  });

  // Configurar/injetar cookies
  app.post('/api/perfis/:nome/configure', async (req, res) => {
    const nome = req.params.nome;
    logger.info('POST /api/perfis/:nome/configure chamada', { nome });
    const op = String(req.headers['x-operator'] || 'unknown');
    if (!nome) return res.json({ ok: false, error: 'nome ausente' });
    try { assertPerfilExists(fileStore, nome); } catch(e) {
      logger.warn('Tentativa de configurar perfil inexistente ou inválido', { nome, error: e && e.message });
      return res.json({ ok:false, error:e.message }); 
    }
    await issues.append(nome, 'admin_configure_request', `by=${op}`);
    try { await resumeCellsForHuman(workerClient, 'configure:' + String(nome).slice(0,40)); } catch {}
    try {
      // Enterprise hardening (sem achismo):
      // Quando o configure é manual (UI/admin), isole o servidor para evitar:
      // - nurseTick reabrir perfis (desired.active) no meio da injeção
      // - swap_open (fechar outros perfis) causado por tentativa de abrir perfis enquanto RAM oscila
      // - Robe iniciar execução no meio do configure
      //
      // Obs: stock_provision já possui lock global próprio em scripts/dashboard.js.
      const opTrim = String(op || '').trim();
      const isStockProvision = opTrim.toLowerCase().startsWith('stock_provision');
      const lockOwner = `admin_configure:${nome}:${Date.now()}`;
      let gotLock = false;
      if (!isStockProvision) {
        try {
          const lk = provisionLock.tryAcquire({ owner: lockOwner, ttlMs: 30 * 60 * 1000, meta: { op: 'admin_configure', nome, by: opTrim || null } });
          if (!lk || !lk.ok) {
            const curOwner = lk && lk.lock && lk.lock.owner ? String(lk.lock.owner) : '';
            return res.json({ ok: false, error: `configure_lock_busy${curOwner ? ` owner=${curOwner}` : ''}` });
          }
          gotLock = true;
        } catch (e) {
          return res.json({ ok: false, error: `configure_lock_error ${(e && e.message) || String(e)}` });
        }
      }
      // Cadastro (stock): timeout alinhado ao client do dashboard (até ~8–10min).
      // Timeout curto (3min) fazia o API retornar "Timeout..." enquanto o worker
      // ainda rodava → stock_provision retryava configure em cima do humano/captcha.
      const configureTimeoutMs = require('./serverConfig').readServerConfigEffective().cadastro?.proxyEnabled===true ? 25*60*1000 : isStockProvision
        ? Math.max(180000, Number(process.env.STOCK_CONFIGURE_WORKER_TIMEOUT_MS || (10 * 60 * 1000)) || (10 * 60 * 1000))
        : Math.max(180000, Number(process.env.CONFIGURE_WORKER_TIMEOUT_MS || 180000) || 180000);
      // Passa operador para o worker decidir se deixa em modo humano (admin) ou segue fluxo automático (stock_provision)
      const resp = await workerClient.sendWorkerCommand('configure', { nome, operator: (isStockProvision ? opTrim : lockOwner) }, { timeoutMs: configureTimeoutMs });
      logger.info('Perfil configurado por API', { nome });
      return res.json(resp);
    } catch (e) {
      logger.error('Erro fatal na rota configurar perfil', { nome, rota: '/api/perfis/:nome/configure', error: e && e.message }, e);
      return res.json({ ok: false, error: (e && e.message) || 'configure_failed' });
    } finally {
      try {
        // best-effort: libera lock manual (se adquirido)
        const opTrim = String(op || '').trim();
        const isStockProvision = opTrim.toLowerCase().startsWith('stock_provision');
        if (!isStockProvision) {
          // lockOwner foi gerado acima; recomputa com mesmo formato usando "nome" + janela curta
          // Para robustez, só force release se o lock atual for admin_configure:<nome>:*
          const cur = provisionLock.get();
          const curOwner = String(cur && cur.lock && cur.lock.owner || '').trim();
          if (cur && cur.active && curOwner.startsWith(`admin_configure:${nome}:`)) {
            provisionLock.release({ owner: curOwner, force: true });
          }
        }
      } catch {}
    }
  });

  // ===== NOVO: login_remediate via API (para stock_provision usar o mesmo motor do login_required) =====
  app.post('/api/perfis/:nome/login-remediate', async (req, res) => {
    const nome = req.params.nome;
    logger.info('POST /api/perfis/:nome/login-remediate chamada', { nome });
    try {
      const op = String(req.headers['x-operator'] || '').trim();
      const operator = op || `admin_login_remediate:${nome}:${Date.now()}`;
      const options = (req.body && typeof req.body === 'object') ? (req.body.options || req.body) : {};
      // Timeout alto: fluxo pode levar até ~8min (cookies + login FB + login Msg + cookies)
      const timeoutMs = Math.max(120_000, Number(options && options.timeoutMs || 0) || (9 * 60 * 1000));
      const resp = await workerClient.sendWorkerCommand(
        'login_remediate',
        { nome, operator, options: options && typeof options === 'object' ? options : {} },
        { timeoutMs }
      ).catch(e => {
        logger.error('Erro ao enviar login_remediate p/ worker', { nome, error: e && e.message }, e);
        return { ok: false, error: (e && e.message) || String(e) };
      });
      if (!resp || resp.ok === false) {
        return res.json({ ok: false, error: (resp && resp.error) ? String(resp.error) : 'login_remediate_failed', details: resp || null });
      }
      return res.json({ ok: true, result: resp });
    } catch (e) {
      logger.error('Erro fatal na rota login-remediate', { nome, rota: '/api/perfis/:nome/login-remediate', error: e && e.message }, e);
      return res.status(500).json({ ok: false, error: (e && e.message) || String(e) });
    }
  });

  // ===== NOVO: login_remediate via API (cluster-safe) =====
  // Motivação enterprise: evitar "dois workers" (workerClient.js) abrindo Chrome fora do cluster,
  // o que faz o dashboard mostrar active=0 mesmo com navegador aberto.
  //
  // POST /api/perfis/:nome/login-remediate
  // Body: { options?, timeoutMs? }
  app.post('/api/perfis/:nome/login-remediate', async (req, res) => {
    const nome = req.params.nome;
    const op = String(req.headers['x-operator'] || '').trim() || `api_login_remediate:${nome}:${Date.now()}`;
    if (!nome) return res.json({ ok: false, error: 'nome ausente' });
    try { assertPerfilExists(fileStore, nome); } catch (e) {
      return res.json({ ok: false, error: (e && e.message) || String(e) });
    }
    const timeoutMs = Math.max(60_000, Number(req?.body?.timeoutMs || 0) || (6 * 60 * 1000));
    const options = (req && req.body && typeof req.body.options === 'object' && req.body.options) ? req.body.options : {};
    try { await issues.append(nome, 'mil_action', `login_remediate_api_request by=${op}`); } catch {}
    try {
      const resp = await workerClient.sendWorkerCommand(
        'login_remediate',
        { nome, operator: op, options },
        { timeoutMs }
      );
      return res.json(resp || { ok: false, error: 'login_remediate_no_response' });
    } catch (e) {
      return res.json({ ok: false, error: (e && e.message) || String(e) });
    }
  });

  // ===== NOVO: atualização vinda do Estoque (label/login/senha/cookies) =====
  // Usado pelo comando remoto stock_push_account_update.
  // Segurança: só aceita com header x-operator=stock_push (CT).
  app.post('/api/perfis/:nome/stock-update', async (req, res) => {
    const nome = req.params.nome;
    const op = String(req.headers['x-operator'] || '').trim();
    if (!nome) return res.json({ ok: false, error: 'nome ausente' });
    if (op !== 'stock_push') return res.json({ ok: false, error: 'stock_update_forbidden' });
    try { assertPerfilExists(fileStore, nome); } catch(e) {
      return res.json({ ok:false, error:e.message });
    }
    try {
      const label = (req.body && req.body.label != null) ? String(req.body.label || '').trim() : null;
      const login = (req.body && req.body.login != null) ? String(req.body.login || '').trim() : null;
      const password = (req.body && req.body.password != null) ? String(req.body.password || '') : null;
      const hasTwoFa = !!(req.body && (Object.prototype.hasOwnProperty.call(req.body, 'twoFa') || Object.prototype.hasOwnProperty.call(req.body, 'two_fa')));
      const hasRecoveryEmail = !!(req.body && (Object.prototype.hasOwnProperty.call(req.body, 'recoveryEmail') || Object.prototype.hasOwnProperty.call(req.body, 'recovery_email')));
      const twoFaIn = hasTwoFa ? String((req.body.twoFa != null ? req.body.twoFa : req.body.two_fa) || '').trim() : null;
      const recoveryEmailIn = hasRecoveryEmail ? String((req.body.recoveryEmail != null ? req.body.recoveryEmail : req.body.recovery_email) || '').trim() : null;
      const cookiesInput = (req.body && req.body.cookies != null) ? req.body.cookies : null;
      const uaPresetIdIn = (req.body && req.body.uaPresetId != null)
        ? String(req.body.uaPresetId || '').trim()
        : '';
      let presetApplied = null;
      const currentIdentity = await manifestStore.read(nome);
      if (uaPresetIdIn && !currentIdentity?.pcIdentitySource) {
        try { presetApplied = fileStore.getUaPresetById(uaPresetIdIn); } catch {}
        if (!presetApplied || !presetApplied.id) {
          return res.json({ ok: false, error: 'ua_preset_unknown' });
        }
      }
      const applyPreset = (m) => {
        if (!presetApplied) return m;
        m.uaPresetId = String(presetApplied.id);
        if (presetApplied.uaString) m.uaString = presetApplied.uaString;
        m.uaCh = presetApplied.uaCh || {};
        m.fp = {
          viewport: presetApplied.viewport || { width: 1366, height: 768 },
          dpr: presetApplied.dpr || 1,
          hardwareConcurrency: presetApplied.hardwareConcurrency || 4
        };
        return m;
      };
      // Por padrão, NUNCA reinjetar cookies ao receber atualização do CT.
      // Reinjeção só acontece quando explicitamente solicitado (ação manual/operacional).
      const applyCookies = !!(req.body && (req.body.applyCookies === true || req.body.applyCookies === 1 || String(req.body.applyCookies || '').trim() === '1'));

      // Atualiza label no perfis.json (UI)
      if (label) {
        try { fileStore.updatePerfilLabel(nome, label); } catch {}
      }

      // Atualiza manifest (fonte de verdade do perfil)
      let cookiesUpdated = false;
      let authUpdate = null;
      const prepareStockAuth = (before, after) => {
        const next = require('./passwordRenewal').prepareUpdate(before, after);
        authUpdate = next.stockAuthUpdate?.pending ? next.stockAuthUpdate : null;
        return next;
      };
      if (cookiesInput) {
        const cookiesArr = require('./utils').normalizeCookies(cookiesInput);
        if (
          !cookiesArr.length ||
          !cookiesArr.find(c => c.name === 'c_user') ||
          !cookiesArr.find(c => c.name === 'xs')
        ) {
          return res.json({ ok:false, error:'cookies_invalid' });
        }
        cookiesUpdated = true;
        await manifestStore.update(nome, (m) => {
          m = m || {};
          const before = { ...m };
          m.cookies = cookiesArr;
          if (label) m.label = label;
          if (login != null) m.login = login;
          if (password != null) m.password = password;
          if (twoFaIn) m.twoFa = twoFaIn;
          if (recoveryEmailIn) m.recoveryEmail = recoveryEmailIn;
          return prepareStockAuth(before, applyPreset(m));
        });
      } else {
        await manifestStore.update(nome, (m) => {
          m = m || {};
          const before = { ...m };
          if (label) m.label = label;
          if (login != null) m.login = login;
          if (password != null) m.password = password;
          if (twoFaIn) m.twoFa = twoFaIn;
          if (recoveryEmailIn) m.recoveryEmail = recoveryEmailIn;
          return prepareStockAuth(before, applyPreset(m));
        });
      }

      if (presetApplied) {
        const fpNext = {
          viewport: presetApplied.viewport || { width: 1366, height: 768 },
          dpr: presetApplied.dpr || 1,
          hardwareConcurrency: presetApplied.hardwareConcurrency || 4
        };
        fileStore.withPerfisFileLockUpdate((arr) => {
          const list = Array.isArray(arr) ? arr : [];
          const i = list.findIndex((p) => p && p.nome === nome);
          if (i < 0) return list;
          list[i].uaPresetId = String(presetApplied.id);
          if (presetApplied.uaString) list[i].uaString = presetApplied.uaString;
          list[i].uaCh = presetApplied.uaCh || {};
          list[i].fp = fpNext;
          return list;
        }, { caller: 'stock-update', reason: 'preset_restore' });
        try {
          const latest = (fileStore.loadPerfisJson() || []).find((p) => p && p.nome === nome);
          if (latest) fileStore.writePerfilRecord(latest, { caller: 'stock-update-preset' });
        } catch {}
      }

      // Store auth changes before queuing cadastro. Only its healthy chair may
      // touch the browser. An unacknowledged push can safely retry this step.
      if (authUpdate) {
        const saved = await manifestStore.read(nome);
        if (saved?.stockAuthUpdate?.id !== authUpdate.id) throw Error('stock_auth_update_not_saved');
        await fileStore.withDesiredFileLockUpdate(d => {
          if (!d.perfis?.[nome]) throw Error('perfil inexistente');
          d.perfis[nome] = require('./passwordRenewal').queue(d.perfis[nome], authUpdate);
          return d;
        });
        await manifestStore.update(nome, m => m.stockAuthUpdate?.id === authUpdate.id
          ? { ...m, stockAuthUpdate: { ...m.stockAuthUpdate, pending: false, queuedAt: Date.now() } } : m);
      }

      // Compatibility for an explicit apply request with unchanged credentials.
      if (!authUpdate && cookiesUpdated && applyCookies) {
        try {
          const resp = await workerClient.sendWorkerCommand('configure', { nome }, { timeoutMs: 180000 });
          if (!resp || resp.ok !== true) {
            return res.json({ ok:false, error:(resp && resp.error) ? String(resp.error) : 'configure_failed' });
          }
        } catch (e) {
          return res.json({ ok:false, error:(e && e.message) || String(e) });
        }
      }

      return res.json({
        ok: true,
        cookiesUpdated: !!cookiesUpdated,
        applied: !!(!authUpdate && cookiesUpdated && applyCookies),
        loginQueued: !!authUpdate,
        uaPresetId: presetApplied ? String(presetApplied.id) : null
      });
    } catch (e) {
      return res.json({ ok: false, error: (e && e.message) || String(e) });
    }
  });

  // Iniciar atendimento/postagem
  app.post('/api/perfis/:nome/start-work', async (req, res) => {
    const nome = req.params.nome;
    logger.info('POST /api/perfis/:nome/start-work chamada', { nome });
    // Ultra enterprise: se UI não mandar x-operator, tratar como manual (para pós-probe/identidade).
    const opRaw = String(req.headers['x-operator'] || 'unknown');
    const op = (!opRaw || opRaw === 'unknown') ? 'ui' : opRaw;
    if (!nome) return res.json({ ok: false, error: 'nome ausente' });
    try { assertPerfilExists(fileStore, nome); } catch(e) {
      logger.warn('Tentativa de start_work perfil inexistente ou inválido', { nome, error: e && e.message });
      return res.json({ ok:false, error:e.message }); 
    }
    await issues.append(nome, 'admin_start_work_request', `by=${op}`);

    // Enterprise (produção): perfil recém-provisionado via Estoque deve entrar com
    // Robe pausado por 24h, mas Virtus ON imediatamente.
    // Regra do lead: conta nova = garantir 24h (mínimo) para não postar cedo.
    // Se o operador já liberou via Robe Play/Liberar Robe, não rearmar o pause.
    if (op && String(op).toLowerCase().startsWith('stock_provision')) {
      try {
        const manifestStore = require('./manifestStore.js');
        const { getNewAccountPauseManualRelease } = require('./robeManualRelease.js');
        const plus24 = 24 * 60 * 60 * 1000;
        await manifestStore.update(nome, (m) => {
          const now = Date.now();
          m = m || {};
          if (getNewAccountPauseManualRelease(m, nome)) return m;
          const desiredUntil = now + plus24;
          const curUntil = Number(m.robeCooldownUntil || 0) || 0;
          // Garantia: pelo menos 24h a partir de agora (não encurta cooldown maior).
          m.robeCooldownUntil = Math.max(curUntil, desiredUntil);
          m.robeCooldownRemainingMs = 0;
          const r = String(m.robePauseReason || '');
          if (String(r).toLowerCase() !== 'limit_posting') {
            m.robePauseReason = 'new_account';
          }
          return m;
        });
      } catch (e) {
        try { await issues.append(nome, 'robe24h_failed', `auto_new_account:${(e && e.message) || String(e)}`); } catch {}
      }
    }

    try {
      await fileStore.withDesiredFileLockUpdate(desired => {
        desired._cellsStopped = false;
        try { fileStore.clearBootStartClosedOnOpen(desired, op); } catch {}
        desired.perfis = desired.perfis || {};
        desired.perfis[nome] = { ...(desired.perfis[nome] || {}), virtus: 'on', active: true };
        return desired;
      }, { resumeCells: true });
    } catch (e) {
      logger.error('Erro ao patchDesired para start_work', { nome, error: e && e.message }, e);
    }
    try {
      await resumeCellsForHuman(workerClient, 'start_work:' + String(nome || '').slice(0, 40));
    } catch {}
    // Reabrir após o cadastro pode esperar uma cadeira do Virtus. O prazo da
    // chamada acompanha essa espera, em vez de anunciar falha com o worker vivo.
    const proxyStart = /^stock_provision(?::|$)/i.test(op) || serverConfig.readServerConfigEffective().virtus?.proxyEnabled === true;
    const startDeadline = Date.now() + (proxyStart ? 25 * 60 * 1000 : 120000);
    const commandTimeout = () => Math.max(1, Math.min(proxyStart ? 25 * 60 * 1000 : 60000, startDeadline - Date.now()));
    const r1 = await workerClient.sendWorkerCommand('activate', { nome, operator: op }, { timeoutMs: commandTimeout() }).catch(e => {
      logger.error('Erro ao enviar activate p/ worker em start_work', { nome, error: e && e.message }, e);
      return null;
    });
    if (!r1 || r1.ok !== true) {
      // PATCH — se falhar, segure activationHeldUntil 60s
      const activateErr = (r1 && r1.error) || 'activate_failed';
      if (/kill_guard_until/i.test(String(activateErr))) {
        logger.warn('Ativação transitória bloqueada por kill_guard_until (start_work)', { nome, error: activateErr });
      } else {
        logger.error('Falha ao ativar perfil para start_work', { nome, error: activateErr });
      }
      try {
        const statusPath = fileStore.statusPath || path.join(__dirname, '../dados/status.json');
        const st = fs.existsSync(statusPath) ? JSON.parse(fs.readFileSync(statusPath, 'utf8')) : null;
        if (st && Array.isArray(st.perfis)) {
          const ent = st.perfis.find(p => p && p.nome === nome);
          if (ent) ent.activationHeldUntil = Date.now() + 5000;
          fileStore.writeJsonAtomic && fileStore.writeJsonAtomic(statusPath, st);
        }
      } catch (e) {
        logger.error('Falha ao atualizar activationHeldUntil em erro de activate/start_work', { nome, error: e && e.message }, e);
      }
      return res.json({ ok: false, error: activateErr });
    }
    const r2 = await workerClient.sendWorkerCommand('start_work', { nome, operator: op }, { timeoutMs: commandTimeout() }).catch(e => {
      logger.error('Erro ao enviar start_work p/ worker', { nome, error: e && e.message }, e);
      return null;
    });
    if (!r2 || r2.ok !== true) {
      // PATCH — se falhar, segure activationHeldUntil 5s (alinhado com padrão do sistema)
      logger.error('Falha ao start_work', { nome, error: (r2 && r2.error) || 'start_work_failed' });
      try {
        const statusPath = fileStore.statusPath || path.join(__dirname, '../dados/status.json');
        const st = fs.existsSync(statusPath) ? JSON.parse(fs.readFileSync(statusPath, 'utf8')) : null;
        if (st && Array.isArray(st.perfis)) {
          const ent = st.perfis.find(p => p && p.nome === nome);
          if (ent) ent.activationHeldUntil = Date.now() + 5000;
          fileStore.writeJsonAtomic && fileStore.writeJsonAtomic(statusPath, st);
        }
      } catch (e) {
        logger.error('Falha ao atualizar activationHeldUntil em erro de start_work', { nome, error: e && e.message }, e);
      }
      return res.json({ ok: false, error: (r2 && r2.error) || 'start_work_failed' });
    }
    logger.info('Start work realizado por API', { nome, skipped: r2 && r2.skipped ? r2.skipped : null });
    const out = { ok: true };
    if (r2 && r2.skipped) out.skipped = r2.skipped;
    return res.json(out);
  });

  // Verificar ID (documento Marketplace) — overlay/humano; NÃO marca ID-sim do dia
  app.post('/api/perfis/:nome/verify-id', async (req, res) => {
    const nome = req.params.nome;
    logger.info('POST /api/perfis/:nome/verify-id chamada', { nome });
    const op = String(req.headers['x-operator'] || 'unknown');
    if (!nome) return res.json({ ok: false, error: 'nome ausente' });
    try { assertPerfilExists(fileStore, nome); } catch (e) {
      logger.warn('Tentativa de verify-id em perfil inexistente ou inválido', { nome, error: e && e.message });
      return res.json({ ok: false, error: e.message });
    }
    try { await issues.append(nome, 'admin_verify_id_request', `by=${op}`); } catch {}
    try {
      const resp = await workerClient.sendWorkerCommand('human-verify-id', { nome }, { timeoutMs: 450000 });
      return res.json(resp);
    } catch (e) {
      logger.error('Erro fatal na rota verify-id', { nome, error: e && e.message }, e);
      return res.json({ ok: false, error: (e && e.message) || 'verify_id_failed' });
    }
  });

  // Same manual renewal handler used by the human overlay.
  app.post('/api/perfis/:nome/renew-listings', async (req, res) => {
    const nome = req.params.nome;
    try {
      assertPerfilExists(fileStore, nome);
      const result = await workerClient.sendWorkerCommand('renew-listings', {
        nome, mode:'manual', closeAfter:false
      }, {timeoutMs:35*60*1000});
      return res.json(result);
    } catch (error) {
      return res.json({ok:false,error:String(error.message||error)});
    }
  });

  // Invocar humano
  app.post('/api/perfis/:nome/invoke-human', async (req, res) => {
    const nome = req.params.nome;
    logger.info('POST /api/perfis/:nome/invoke-human chamada', { nome });
    const op = String(req.headers['x-operator'] || 'unknown');
    if (!nome) return res.json({ ok: false, error: 'nome ausente' });
    try { assertPerfilExists(fileStore, nome); } catch(e) {
      logger.warn('Tentativa de invoke-human em perfil inexistente ou inválido', { nome, error: e && e.message });
      return res.json({ ok:false, error:e.message });
    }
    await issues.append(nome, 'admin_invoke_human_request', `by=${op}`);
    try { await resumeCellsForHuman(workerClient, 'invoke-human:' + String(nome).slice(0,40)); } catch {}
    try {
      // Handler limita nav/overlay; margem para wait de Robe (cap 45s) + IPC.
      const resp = await workerClient.sendWorkerCommand('invoke_human', { nome }, { timeoutMs: require('./serverConfig').readServerConfigEffective().virtus?.proxyEnabled===true ? 25*60*1000 : 120000 });
      logger.info('Comando invoke_human disparado', { nome });
      return res.json(resp);
    } catch (e) {
      logger.error('Erro fatal na rota invoke_human', { nome, rota: '/api/perfis/:nome/invoke-human', error: e && e.message }, e);
      return res.json({ ok: false, error: (e && e.message) || 'invoke_human_failed' });
    }
  });

  // Invocar Humano em TODOS os navegadores ATIVOS (não abre navegadores fechados)
  app.post('/api/perfis/invoke-human-all-active', async (req, res) => {
    try {
      await issues.append('system', 'admin_invoke_human_request', 'mass_invoke_all_active');
      const st = await workerClient.sendWorkerCommand('get-status', {}, { timeoutMs: 25000 });
      const perfis = Array.isArray(st && st.perfis) ? st.perfis : [];
      const ativos = perfis.filter(p => p.active && !p.humanControl);
      let okCount = 0, fail = [];
      for (const p of ativos) {
        try {
          // ====== ALTERAÇÃO ======
          await issues.append(p.nome, 'admin_invoke_human_request', 'by=mass');
          const r = await workerClient.sendWorkerCommand('invoke_human', { nome: p.nome }, { timeoutMs: 60000 });
          if (r && r.ok) okCount++;
          else fail.push(p.nome);
        } catch (e) {
          fail.push(p.nome);
        }
      }
      if (fail.length) return res.json({ ok: false, invoked: okCount, failed: fail });
      return res.json({ ok: true, invoked: okCount });
    } catch (e) {
      return res.json({ ok: false, error: e && e.message || String(e) });
    }
  });

  // ===== NOVO ENDPOINT: Retomar trabalho em todos ATIVOS + humanControl (conforme instrução) =====
  app.post('/api/perfis/human-resume-all', async (req, res) => {
    const limit = pLimit(parseInt(process.env.RESUME_ALL_CONCURRENCY || '4', 10));
    try {
      await issues.append('system', 'admin_human_resume_request', 'mass_resume_all');

      const st = await workerClient.sendWorkerCommand('get-status', {}, { timeoutMs: 25000 });
      const perfis = Array.isArray(st && st.perfis) ? st.perfis : [];
      // Filtro: somente ativos + humanControl; ignora congelados (opcional)
      const candidatos = perfis.filter(p =>
        p && p.active === true && p.humanControl === true && !(p.robeFrozenUntil && p.robeFrozenUntil > Date.now())
      );

      let okCount = 0;
      const failed = [];
      const tasks = candidatos.map(p => limit(async () => {
        try {
          await issues.append(p.nome, 'admin_human_resume_request', 'by=mass');
          const r = await workerClient.sendWorkerCommand('human-resume', { nome: p.nome }, { timeoutMs: 60000 });
          if (r && r.ok) okCount++; else failed.push(p.nome);
        } catch (e) {
          failed.push(p.nome);
        }
      }));
      await Promise.all(tasks);

      return failed.length
        ? res.json({ ok: false, resumed: okCount, failed, total: candidatos.length })
        : res.json({ ok: true, resumed: okCount, total: candidatos.length });

    } catch (e) {
      return res.json({ ok: false, error: e && e.message || String(e) });
    }
  });

  // Robe Play
  app.post('/api/perfis/:nome/robe-play', async (req, res) => {
    const nome = req.params.nome;
    logger.info('POST /api/perfis/:nome/robe-play chamada', { nome });
    const op = String(req.headers['x-operator'] || 'unknown');
    // #region agent log
    try { provisionAudit.append({ ts: Date.now(), event: 'dbg_api_robe_play_entry', nome: String(nome || ''), op: String(op || '') }); } catch {}
    // #endregion
    if (!nome) return res.json({ ok: false, error: 'nome ausente' });
    try { assertPerfilExists(fileStore, nome); } catch(e) {
      logger.warn('Tentativa de robe-play para perfil inexistente ou inválido', { nome, error: e && e.message });
      return res.json({ ok:false, error:e.message });
    }
    await issues.append(nome, 'admin_robe_play_request', `by=${op}`);
    try {
      const resp = await workerClient.sendWorkerCommand('robe-play', { nome });
      logger.info('Comando robe-play disparado', { nome });
      // #region agent log
      try { provisionAudit.append({ ts: Date.now(), event: 'dbg_api_robe_play_resp', nome: String(nome || ''), ok: !!(resp && resp.ok), error: (resp && resp.error) ? String(resp.error) : null }); } catch {}
      // #endregion
      return res.json(resp);
    } catch (e) {
      logger.error('Erro fatal na rota robe-play', { nome, rota: '/api/perfis/:nome/robe-play', error: e && e.message }, e);
      return res.json({ ok: false, error: (e && e.message) || 'robe_play_failed' });
    }
  });

  // Robe 24h (individual)
  app.post('/api/perfis/:nome/robe-24h', async (req, res) => {
    const nome = req.params.nome;
    logger.info('POST /api/perfis/:nome/robe-24h chamada', { nome });
    const op = String(req.headers['x-operator'] || 'unknown');
    if (!nome) return res.json({ ok: false, error: 'nome ausente' });
    try { assertPerfilExists(fileStore, nome); } catch(e) {
      logger.warn('Tentativa de robe-24h para perfil inexistente ou inválido', { nome, error: e && e.message });
      return res.json({ ok:false, error:e.message });
    }
    await issues.append(nome, 'admin_robe24h_request', `by=${op}`);
    const manifestStore = require('./manifestStore.js');
    const plus24 = 24 * 60 * 60 * 1000;
    try {
      await manifestStore.update(nome, man => {
        const now = Date.now();
        man = man || {};
        man.robeCooldownUntil = now + plus24; // worker em working
        man.robeCooldownRemainingMs = 0; // worker não working
        man.robePauseReason = 'manual';    // <-- NOVO!
        return man;
      });
      logger.info('Robe 24h aplicado manualmente', { nome });
      res.json({ ok: true });
    } catch (e) {
      logger.error('Falha ao aplicar robe 24h', { nome, rota: '/api/perfis/:nome/robe-24h', error: e && e.message }, e);
      await issues.append(nome, 'robe24h_failed', e && e.message || e);
      res.json({ ok: false, error: 'Não foi possível aplicar pause 24h: ' + (e && e.message || e) });
    }
  });

  // ===== PASSO 3 — Adicionar endpoint POST /api/perfis/:nome/custom-virtus-message =====
  // POST /api/perfis/:nome/custom-virtus-message — atualiza mensagem personalizada Virtus
  app.post('/api/perfis/:nome/custom-virtus-message', async (req, res) => {
    const nome = req.params.nome;
    const { enabled, message } = req.body || {};
    if (!nome) return res.json({ ok: false, error: 'nome ausente' });
    try { assertPerfilExists(fileStore, nome); } catch(e) {
      logger.warn('Tentativa de custom-virtus para perfil inexistente', { nome, error: e && e.message });
      return res.json({ ok:false, error:e.message });
    }
    try {
      await manifestStore.update(nome, m => {
        m = m || {};
        m.customVirtusMessageEnabled = !!enabled;
        m.customVirtusMessage = String(message || '');
        return m;
      });
      res.json({ ok:true });
    } catch (e) {
      res.json({ ok:false, error: (e && e.message) || String(e) });
    }
  });

  // *** INÍCIO DA ALTERAÇÃO SOLICITADA ***
  // Define o modo do Robe por perfil ('itens' ou 'veiculos')
  app.post('/api/perfis/:nome/robe-mode', async (req, res) => {
    const nome = req.params.nome;
    const { mode } = req.body || {};
    if (!nome) return res.json({ ok: false, error: 'nome ausente' });
    try { assertPerfilExists(fileStore, nome); } catch(e) {
      return res.json({ ok:false, error:e.message });
    }
    let m = String(mode || '').toLowerCase();
    if (m !== 'itens' && m !== 'veiculos') {
      return res.json({ ok: false, error: 'mode inválido (use "itens" ou "veiculos")' });
    }
    const countryGeo = require('./countryGeo.js');
    if (m === 'veiculos' && countryGeo.allowsVehicles() !== true) {
      m = 'itens';
    }
    try {
      await manifestStore.update(nome, (man) => {
        man = man || {};
        man.robeMode = m;
        return man;
      });
      res.json({ ok:true, robeMode: m });
    } catch (e) {
      res.json({ ok:false, error: (e && e.message) || String(e) });
    }
  });
  // *** FIM DA ALTERAÇÃO SOLICITADA ***

  // Retomar trabalho (desabilita controle humano e religa virtus/robe)
  // ***** MODIFICADO CONFORME INSTRUÇÃO *****
  app.post('/api/perfis/:nome/human-resume', async (req, res) => {
    const nome = req.params.nome;
    logger.info('POST /api/perfis/:nome/human-resume chamada', { nome });
    const op = String(req.headers['x-operator'] || 'unknown');
    try { provisionAudit.append({ ts: Date.now(), event: 'api_human_resume_entry', nome: String(nome||''), op: op || null }); } catch {}
    if (!nome) return res.json({ ok: false, error: 'nome ausente' });
    try { assertPerfilExists(fileStore, nome); } catch(e) {
      logger.warn('Tentativa de human-resume para perfil inexistente ou inválido', { nome, error: e && e.message });
      return res.json({ ok:false, error:e.message });
    }
    await issues.append(nome, 'admin_human_resume_request', `by=${op}`);
    // Marca o "fine" do modo humano e ativa virtus novamente
    try {
      const resp = await workerClient.sendWorkerCommand('human-resume', { nome }, { timeoutMs: 60000 }).catch(()=>null);
      if (!resp || resp.ok !== true) {
        logger.error('Falha em human-resume para perfil', { nome, error: (resp && resp.error) || 'human_resume_failed' });
        try { provisionAudit.append({ ts: Date.now(), event: 'api_human_resume_resp', nome: String(nome||''), ok: false, error: String((resp && resp.error) || 'human_resume_failed') }); } catch {}
        return res.json({ ok: false, error: (resp && resp.error) || 'human_resume_failed' });
      }
      logger.info('Human resume aplicado', { nome });
      try { provisionAudit.append({ ts: Date.now(), event: 'api_human_resume_resp', nome: String(nome||''), ok: true }); } catch {}
      return res.json({ ok: true });
    } catch (e) {
      logger.error('Erro fatal na rota human-resume', { nome, rota: '/api/perfis/:nome/human-resume', error: e && e.message }, e);
      return res.json({ ok: false, error: e && e.message || String(e) });
    }
  });

  // Descongelar perfil manualmente
  app.post('/api/perfis/:nome/unfreeze', async (req, res) => {
    const nome = req.params.nome;
    logger.info('POST /api/perfis/:nome/unfreeze chamada', { nome });
    const op = String(req.headers['x-operator'] || 'unknown');
    if (!nome) return res.json({ ok: false, error: 'nome ausente' });
    try { assertPerfilExists(fileStore, nome); } catch(e) {
      logger.warn('Tentativa de unfreeze de perfil inexistente ou inválido', { nome, error: e && e.message });
      return res.json({ ok:false, error:e.message });
    }
    await issues.append(nome, 'admin_unfreeze', `by=${op}`);
    // Passa comando ao worker e retorna resultado
    try {
      const resp = await workerClient.sendWorkerCommand('unfreeze', { nome }, { timeoutMs: 10000 });
      logger.info('Perfil descongelado pelo admin', { nome });
      res.json(resp);
    } catch (e) {
      logger.error('Erro ao descongelar perfil', { nome, rota: '/api/perfis/:nome/unfreeze', error: e && e.message }, e);
      res.json({ ok: false, error: e && e.message || String(e) });
    }
  });

  app.post('/api/ua-presets/realign', async (req, res) => {
    const op = String(req.headers['x-operator'] || req.body && req.body.operator || 'unknown');
    const dryRun = !!(req.body && (req.body.dryRun === true || req.body.dryRun === 1 || req.body.dryRun === '1'));
    logger.info('POST /api/ua-presets/realign', { dryRun, operator: op });
    try {
      if (!workerClient || typeof workerClient.sendWorkerCommand !== 'function') {
        return res.json({ ok: false, error: 'worker_client_unavailable' });
      }
      const resp = await workerClient.sendWorkerCommand('ua-presets-realign', {
        dryRun,
        operator: op
      }, { timeoutMs: 180000 });
      return res.json(resp && typeof resp === 'object' ? resp : { ok: false, error: 'empty_realign_response' });
    } catch (e) {
      logger.error('Erro na rota ua-presets/realign', { error: e && e.message }, e);
      return res.json({ ok: false, error: e && e.message || String(e) });
    }
  });

  // Descongelar todos os perfis
  app.post('/api/perfis/unfreeze-all', async (req, res) => {
    const op = String(req.headers['x-operator'] || 'unknown');
    logger.info('POST /api/perfis/unfreeze-all chamada', {});
    await issues.append('system', 'admin_unfreeze_all', `by=${op}`);
    try {
      const resp = await workerClient.sendWorkerCommand('unfreeze-all', {}, { timeoutMs: 20000 });
      logger.info('Unfreeze all realizado por API', {});
      res.json(resp);
    } catch (e) {
      logger.error('Erro fatal na rota unfreeze-all', { rota: '/api/perfis/unfreeze-all', error: e && e.message }, e);
      res.json({ ok: false, error: e && e.message || String(e) });
    }
  });

  // Alterar label do perfil (só label)
  app.patch('/api/perfis/:nome/label', async (req, res) => {
    logger.info('PATCH /api/perfis/:nome/label chamada', { nome: req.params && req.params.nome });
    try {
      const nome = req.params.nome;
      const op = String(req.headers['x-operator'] || 'unknown');
      const { novoLabel } = req.body || {};
      if (!nome || !novoLabel) {
        logger.warn('Parâmetros inválidos ao alterar label', { nome, novoLabel });
        return res.json({ ok: false, error: 'Parâmetros inválidos' });
      }
      try { assertPerfilExists(fileStore, nome); } catch(e) { 
        logger.warn('Tentativa de alterar label de perfil inexistente', { nome, error: e && e.message });
        return res.json({ ok:false, error:e.message });
      }
      await issues.append(nome, 'admin_rename_label', `by=${op}`);
      fileStore.updatePerfilLabel(nome, String(novoLabel));
      logger.info('Label do perfil alterado', { nome, novoLabel });
      res.json({ ok: true, renamed: false, labelUpdated: true, nome });
    } catch (e) {
      logger.error('Erro fatal na rota alterar label', { rota: '/api/perfis/:nome/label', nome: req.params && req.params.nome, error: e && e.message }, e);
      res.json({ ok: false, error: e && e.message || String(e) });
    }
  });

  // Rename slug físico (diretório) — só se inativo! + mover userDataDir externo
  app.post('/api/perfis/:nome/rename', async (req, res) => {
    logger.info('POST /api/perfis/:nome/rename chamada', { nome: req.params && req.params.nome });
    try {
      const nome = req.params.nome;
      const op = String(req.headers['x-operator'] || 'unknown');
      const { novoLabel } = req.body || {};
      if (!nome || !novoLabel) {
        logger.warn('Parâmetros inválidos ao renomear perfil', { nome, novoLabel });
        return res.json({ ok: false, error: 'Parâmetros inválidos' });
      }
      try { assertPerfilExists(fileStore, nome); } catch(e) {
        logger.warn('Tentativa de renomear perfil inexistente', { nome, error: e && e.message });
        return res.json({ ok:false, error:e.message });
      }
      const abertoRename = await chromeAbertoNoCluster(nome);
      if (abertoRename === null) {
        return res.json({ ok: false, error: 'Não consegui confirmar se o navegador está fechado. Tente de novo.' });
      }
      if (abertoRename) {
        logger.warn('Tentativa de renomear perfil ativo', { nome });
        return res.json({ ok: false, error: 'Feche o navegador desta conta antes de renomear.' });
      }
      await issues.append(nome, 'admin_rename_slug', `by=${op}`);

      // Renomeia diretório lógico (dados/perfis/NOME) + atualiza manifest interno
      const resp = fileStore.renamePerfilSlug(nome, novoLabel);

      // Atualiza label
      try { fileStore.updatePerfilLabel(resp.nome, String(novoLabel)); } catch (e) {
        logger.warn('Falha ao atualizar label durante rename', { nome, novoLabel, error: e && e.message }, e);
      }

      logger.info('Perfil renomeado com sucesso', { nome, novoLabel });
      res.json({ ok: true, ...resp });
    } catch (e) {
      logger.error('Erro fatal na rota rename', { rota: '/api/perfis/:nome/rename', nome: req.params && req.params.nome, error: e && e.message }, e);
      res.json({ ok: false, error: e && e.message || String(e) });
    }
  });

  // Delete perfil (apenas se inativo!) — remove também userDataDir externo, se existir
  app.delete('/api/perfis/:nome', async (req, res) => {
    logger.info('DELETE /api/perfis/:nome chamada', { nome: req.params && req.params.nome });
    try {
      const nome = req.params.nome;
      const op = String(req.headers['x-operator'] || 'unknown');
      if (!nome) {
        logger.warn('Tentativa de delete perfil sem nome', { nome });
        return res.json({ ok: false, error: 'nome ausente' });
      }
      // Enterprise: DELETE precisa ser IDEMPOTENTE.
      // Se o perfil não existir localmente, isso já é "sucesso" — evita re-tries infinitos do CT (delete_perfis).
      // Mesmo assim, escrevemos tombstone para impedir ressuscitar via recovery/rebuild de userDataDir.
      try { assertPerfilExists(fileStore, nome); } catch (e) {
        logger.warn('Tentativa de delete perfil inexistente (idempotente)', { nome, error: e && e.message });
        // IMPORTANTE (ops): mesmo sem registro em perfis.json, ainda podemos ter sobras a limpar:
        // - desired.perfis[nome]
        // - dados/perfis/<nome>
        // - Chrome User Data/Conveniente/<nome> (best-effort)
        // Isso evita “lixo” persistente e desbloqueia purge seguro posteriormente.
        const cleanup = { desiredRemoved: false, perfDirRemoved: false, userDataDirRemoved: false };
        try { fileStore.writeTombstone && fileStore.writeTombstone(nome, { reason: 'delete_missing_idempotent', by: String(op || '').slice(0, 120), stage: 'already_missing' }); } catch {}
        try {
          // 1) desired: remover completamente (se existir)
          try { await fileStore.removeDesired(nome); cleanup.desiredRemoved = true; } catch {}
          // 2) dados/perfis/<nome>
          try {
            const dir = path.join(fileStore.perfisDir, nome);
            if (dir && fileStore.existsDir && fileStore.existsDir(dir)) {
              fileStore.rimrafSync(dir);
              cleanup.perfDirRemoved = true;
            }
          } catch {}
          // 3) Chrome User Data/Conveniente/<nome> (best-effort)
          try {
            const la = process.env.LOCALAPPDATA;
            const chromeRoot = la
              ? path.join(la, 'Google', 'Chrome', 'User Data')
              : path.join(require('os').homedir(), 'AppData', 'Local', 'Google', 'Chrome', 'User Data');
            const udir = path.join(chromeRoot, 'Conveniente', String(nome));
            if (udir && fileStore.existsDir && fileStore.existsDir(udir)) {
              try {
                const browserHelper = require('./browser.js');
                try { if (browserHelper && browserHelper.killChromeProfileProcesses) browserHelper.killChromeProfileProcesses(udir); } catch {}
              } catch {}
              try { fileStore.rimrafSync(udir); cleanup.userDataDirRemoved = true; } catch {}
            }
          } catch {}
        } catch {}
        return res.json({ ok: true, alreadyDeleted: true, nome, cleanup });
      }
      // Tombstone cedo (anti-ressurreição no boot/recovery)
      try { fileStore.writeTombstone && fileStore.writeTombstone(nome, { reason: 'manual_delete', by: String(op||'').slice(0, 120), stage: 'begin' }); } catch {}
      // Enterprise: delete deve ser robusto — se estiver ativo, fecha automaticamente (hard close) antes de excluir.
      if ((await chromeAbertoNoCluster(nome)) !== false) {
        logger.warn('Delete solicitado para perfil ativo — tentando fechar automaticamente', { nome });
        // 1) marca desired inactive (melhora reconciliação e evita reabrir)
        try {
          await fileStore.withDesiredFileLockUpdate(desired => {
            desired.perfis = desired.perfis || {};
            desired.perfis[nome] = {
              ...(desired.perfis[nome] || {}),
              active: false,
              virtus: 'off',
              humanHold: false
            };
            return desired;
          });
        } catch (e) {
          logger.warn('Falha ao patchDesired durante delete auto-close', { nome, error: e && e.message }, e);
        }
        // 2) chama worker deactivate (hard close) com retry
        let okDeactivate = false;
        let lastErr = null;
        for (let attempt = 1; attempt <= 2; attempt++) {
          try {
            const resp = await workerClient.sendWorkerCommand(
              'deactivate',
              { nome, reason: 'admin_delete', policy: null },
              { timeoutMs: 90000 }
            );
            okDeactivate = !!(resp && resp.ok);
            if (okDeactivate) break;
            lastErr = (resp && resp.error) ? String(resp.error) : 'deactivate_failed';
          } catch (e) {
            lastErr = (e && e.message) || String(e);
          }
          await new Promise(r => setTimeout(r, 1200));
        }
        // Política (2026-01-28): mesmo se falhar, NÃO manter perfil no servidor.
        // Tentamos kill por userDataDir e seguimos com purge local para impedir reabertura/open-all.
        if (!okDeactivate) {
          try {
            const perfisArr = fileStore.loadPerfisJson() || [];
            const perfil = perfisArr.find(p => p && p.nome === nome);
            const udir = perfil && perfil.userDataDir ? String(perfil.userDataDir) : '';
            if (udir) {
              const browserHelper = require('./browser.js');
              try { if (browserHelper && browserHelper.killChromeProfileProcesses) browserHelper.killChromeProfileProcesses(udir); } catch {}
              await new Promise(r => setTimeout(r, 900));
            }
          } catch {}
          logger.error('Delete auto-close falhou — seguindo com purge local (anti-fantasma no perfis.json)', { nome, error: lastErr || 'deactivate_failed' });
        }
      }
      await issues.append(nome, 'admin_delete_perfil', `by=${op}`);

      // ===== Enterprise 110%: enviar para CT (Estoque Excluídas) ANTES de deletar local =====
      // Motivação: evitar duplicidade (mesma conta em 2 servidores) e garantir rastreabilidade no CT.
      // Regra: se CT estiver fora, enfileirar em dados/ct_archive_queue/pending para retry pelo worker.
      let ct = {
        attempted: false,
        ok: false,
        queued: false,
        error: null,
        ticketReject: { attempted: false, ok: false, error: null, rejected: 0, failed: 0 }
      };
      try {
        const fs = require('fs');
        const path = require('path');
        const crypto = require('crypto');
        const { readCtConfig, normalizeCtBaseUrl } = require('./ctConfig');
        const HOSTID_PATH = path.join(__dirname, '..', 'dados', '.telemetry_hostid');
        const CTQ_PENDING = path.join(__dirname, '..', 'dados', 'ct_archive_queue', 'pending');
        const ensureDirSync = (p) => { try { fs.mkdirSync(p, { recursive: true }); } catch {} };
        const readHostId = () => { try { return fs.existsSync(HOSTID_PATH) ? String(fs.readFileSync(HOSTID_PATH, 'utf8') || '').trim() : ''; } catch { return ''; } };
        const hostId = readHostId();
        const cfg = (() => { try { return readCtConfig(); } catch { return null; } })();
        let base = normalizeCtBaseUrl((cfg && cfg.ctBaseUrl) ? cfg.ctBaseUrl : (process.env.CT_BASE_URL || process.env.CT_URL || ''));
        const secret = String((cfg && cfg.logIngestSecret) ? cfg.logIngestSecret : (process.env.LOG_INGEST_SECRET || '')).trim();
        if (!hostId || !base) {
          ct = {
            attempted: true,
            ok: false,
            queued: false,
            error: 'ct_config_missing',
            ticketReject: { attempted: false, ok: false, error: 'ct_config_missing', rejected: 0, failed: 0 }
          };
        } else {
          // Descobrir stockAccountId se existir (ajuda o CT a mapear)
          let stockAccountId = null;
          try {
            const man = await manifestStore.read(nome).catch(()=>null);
            if (man && (man.stockAccountId || man.stock_account_id)) stockAccountId = Number(man.stockAccountId || man.stock_account_id) || null;
          } catch {}
          // Fallback: se manifest não tiver vínculo, perguntar ao CT pelo mapeamento host+perfil.
          if (!stockAccountId) {
            try {
              const Aborter = global.AbortController || require('node-abort-controller');
              const acCred = new Aborter();
              const tCred = setTimeout(() => { try { acCred.abort(); } catch {} }, 8000);
              const respCred = await fetch(`${base}/api/stock/profile_credentials_secret`, {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  ...(secret ? { 'X-Log-Secret': secret } : {})
                },
                body: JSON.stringify({ hostId, profileName: String(nome || '').trim() }),
                signal: acCred.signal
              }).catch(e => ({ ok: false, _err: e }));
              clearTimeout(tCred);
              if (respCred && respCred.ok) {
                const jCred = await respCred.json().catch(()=>null);
                if (jCred && jCred.ok && jCred.stockAccountId) {
                  stockAccountId = Number(jCred.stockAccountId) || null;
                }
              }
            } catch {}
          }

          ct.attempted = true;
          const reason = `manual_delete:${String(op || 'system_delete_perfis').slice(0, 60)}`.slice(0, 120);
          try {
            const Aborter = global.AbortController || require('node-abort-controller');
            const ac = new Aborter();
            const t = setTimeout(() => { try { ac.abort(); } catch {} }, 12000);
            const resp = await fetch(`${base}/api/stock/assigned/archive_with_evidence_secret`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                ...(secret ? { 'X-Log-Secret': secret } : {})
              },
              body: JSON.stringify({
                hostId,
                profileName: String(nome || '').trim(),
                stockAccountId: stockAccountId || null,
                reason,
                by: 'admin',
                evidenceB64: '',
                evidenceUrl: ''
              }),
              signal: ac.signal
            }).catch(e => ({ ok:false, _err: e }));
            clearTimeout(t);
            if (resp && resp.ok) {
              const j = await resp.json().catch(()=>null);
              if (j && j.ok === true) {
                ct.ok = true;
                ct.error = null;
              } else {
                ct.ok = false;
                ct.error = (j && j.error) ? String(j.error) : `http_${resp.status || 0}`;
              }
            } else {
              ct.ok = false;
              ct.error = (resp && resp._err && resp._err.message) ? String(resp._err.message) : 'ct_fetch_failed';
            }
          } catch (e) {
            ct.ok = false;
            ct.error = (e && e.message) ? String(e.message) : String(e);
          }

          if (!ct.ok) {
            // Queue para retry (worker processa ct_archive_queue)
            try {
              ensureDirSync(CTQ_PENDING);
              const flowId = (() => { try { return `manual_delete_${Date.now()}_${crypto.randomUUID()}`; } catch { return `manual_delete_${Date.now()}_${Math.random().toString(16).slice(2)}`; } })();
              const job = {
                createdAt: Date.now(),
                nextAttemptAt: 0,
                attempts: 0,
                stockAccountId: stockAccountId || null,
                profileName: String(nome || ''),
                reason,
                evidencePath: '',
                evidenceUrl: '',
                flowId
              };
              const fp = path.join(CTQ_PENDING, `${Date.now()}_${flowId}_profile_${String(nome||'').replace(/[^a-zA-Z0-9._-]+/g,'_').slice(0,60)}.json`);
              fs.writeFileSync(fp, JSON.stringify(job, null, 2), 'utf8');
              ct.queued = true;
            } catch (e) {
              ct.queued = false;
              ct.error = `ct_queue_failed:${(e && e.message) ? String(e.message) : String(e)}`;
            }
          }

          // Exclusão explícita no servidor: dispara reprovação dos tickets do perfil no CT.
          // Importante: este é o ÚNICO gatilho de auto-reprovação (não depende de perfis.json).
          try {
            ct.ticketReject = { attempted: true, ok: false, error: null, rejected: 0, failed: 0 };
            const Aborter = global.AbortController || require('node-abort-controller');
            const acReject = new Aborter();
            const tReject = setTimeout(() => { try { acReject.abort(); } catch {} }, 12000);
            const respReject = await fetch(`${base}/api/attendance/messenger-delta/account-deleted_secret`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                ...(secret ? { 'X-Log-Secret': secret } : {})
              },
              body: JSON.stringify({
                hostId,
                profileName: String(nome || '').trim(),
                actor: String(op || 'manual_delete').slice(0, 120) || 'manual_delete'
              }),
              signal: acReject.signal
            }).catch((e) => ({ ok: false, _err: e }));
            clearTimeout(tReject);
            if (respReject && respReject.ok) {
              const jr = await respReject.json().catch(() => null);
              if (jr && jr.ok === true) {
                ct.ticketReject.ok = true;
                ct.ticketReject.rejected = Math.max(0, Number(jr.rejected || 0) || 0);
                ct.ticketReject.failed = Math.max(0, Number(jr.failed || 0) || 0);
              } else {
                ct.ticketReject.ok = false;
                ct.ticketReject.error = (jr && jr.error) ? String(jr.error) : `http_${respReject.status || 0}`;
              }
            } else {
              ct.ticketReject.ok = false;
              ct.ticketReject.error = (respReject && respReject._err && respReject._err.message)
                ? String(respReject._err.message)
                : 'ct_ticket_reject_fetch_failed';
            }
          } catch (e) {
            ct.ticketReject.ok = false;
            ct.ticketReject.error = (e && e.message) ? String(e.message) : String(e);
          }
        }
      } catch (e) {
        ct = {
          attempted: true,
          ok: false,
          queued: false,
          error: (e && e.message) ? String(e.message) : String(e),
          ticketReject: { attempted: true, ok: false, error: (e && e.message) ? String(e.message) : String(e), rejected: 0, failed: 0 }
        };
      }

      // Política (2026-01-28): CT é registro; se falhar, seguimos com purge e deixamos rastreio no tombstone.
      if (ct && ct.attempted && ct.ok !== true && ct.queued !== true) {
        logger.error('CT falhou e queue falhou durante delete — seguindo com purge local', { nome, ctError: ct.error });
      }
      if (ct && ct.ticketReject && ct.ticketReject.attempted && ct.ticketReject.ok !== true) {
        logger.error('CT falhou ao reprovar tickets na exclusao de perfil', {
          nome,
          ctTicketRejectError: ct.ticketReject.error
        });
      }

      // Tenta remover userDataDir externo de forma correta (busca perfis.json)
      try {
        const perfisArr = fileStore.loadPerfisJson();
        const perfil = perfisArr.find(p => p && p.nome === nome);
        const udir = perfil && perfil.userDataDir;
        if (udir && fileStore.existsDir(udir)) {
          fileStore.rimrafSync(udir);
        }
      } catch (e) {
        logger.warn('Falha ao remover userDataDir externo em delete', { nome, error: e && e.message }, e);
      }

      // Remove de perfis.json (serializado e atômico; evita corrida em cluster)
      const wr = fileStore.withPerfisFileLockUpdate((arr) => {
        return Array.isArray(arr) ? arr.filter(p => p && p.nome !== nome) : [];
      }, { caller: 'api_perfis_delete', reason: `delete:${nome}` });
      if (!wr || wr.ok === false) {
        return res.json({ ok: false, error: (wr && wr.error) ? String(wr.error) : 'perfis_write_failed' });
      }

      // Remove desired.json COMPLETAMENTE
      try {
        await fileStore.removeDesired(nome);
      } catch (e) {
        logger.warn('Não removeu desired.json durante delete', { nome, error: e && e.message }, e);
      }

      // Remove diretório do perfil (manifest/meta)
      const dir = path.join(fileStore.perfisDir, nome);
      fileStore.rimrafSync(dir);

      // Limpar status.json (cosmético; worker atualizará)
      try {
        const st = fileStore.readJsonSafe(fileStore.statusPath, null);
        if (st && Array.isArray(st.perfis)) {
          st.perfis = st.perfis.filter(p => p && p.nome !== nome);
          fileStore.writeJsonAtomic(fileStore.statusPath, st);
        }
      } catch (e) {
        logger.warn('Não limpou status.json durante delete', { nome, error: e && e.message }, e);
      }

      logger.info('Perfil deletado com sucesso', { nome });
      try {
        fileStore.writeTombstone && fileStore.writeTombstone(nome, {
          reason: 'manual_delete',
          by: String(op||'').slice(0, 120),
          stage: 'done',
          ctAttempted: !!(ct && ct.attempted),
          ctOk: !!(ct && ct.ok),
          ctQueued: !!(ct && ct.queued),
          ctError: ct && ct.error ? String(ct.error).slice(0, 180) : null,
          ctTicketRejectAttempted: !!(ct && ct.ticketReject && ct.ticketReject.attempted),
          ctTicketRejectOk: !!(ct && ct.ticketReject && ct.ticketReject.ok),
          ctTicketRejectError: (ct && ct.ticketReject && ct.ticketReject.error) ? String(ct.ticketReject.error).slice(0, 180) : null
        });
      } catch {}
      const ctArchivePendingOrFailed = !!(ct && ct.ok !== true);
      const ctTicketRejectPendingOrFailed = !!(ct && ct.ticketReject && ct.ticketReject.attempted && ct.ticketReject.ok !== true);
      res.json({
        ok: true,
        ct,
        warning: (ctArchivePendingOrFailed || ctTicketRejectPendingOrFailed) ? 'ct_pending_or_failed' : null
      });
    } catch (e) {
      logger.error('Erro fatal na rota delete perfil', { rota: '/api/perfis/:nome', nome: req.params && req.params.nome, error: e && e.message }, e);
      res.json({ ok: false, error: e && e.message || String(e) });
    }
  });

// ========== ENDPOINT CANÔNICO: abrir todos 24h (identico ao local) ==========
  app.post('/api/perfis/open-all-24h', async (req, res) => {
    const issues = require('./issues.js');
    const op = String(req.headers['x-operator'] || 'bulk_open_all');
    let lockOwner = null;
    let independentProxy = false;
    const releaseOpenAllLock = () => { if (!independentProxy && lockOwner) provisionLock.release({ owner: String(lockOwner) }); };

    try {
      independentProxy = serverConfig.readServerConfigEffective().virtus?.proxyEnabled === true;
      // 0) Lock global: pausa Virtus/Robe durante o mapeamento (open_all_map).
      // - Evita que login_remediate/virtus/robe rodem durante a abertura e baguncem o estado/ordem.
      // - O nurse continua abrindo/probando 1 por vez (owner atravessa o lock).
      lockOwner = `open_all_map:${Date.now()}`;
      if (independentProxy) {
        const current = provisionLock.get();
        const kind = String(current?.lock?.meta?.kind || '');
        const owner = String(current?.lock?.owner || '');
        if (current?.active && !/^(stock_provision|open_all_map)$/.test(kind) && !/^(stock_provision:|open_all_map:)/.test(owner)) {
          return res.json({ ok: false, error: 'open_all_lock_busy owner=' + owner });
        }
      } else {
      try {
        // TTL curto e renovável: workers fazem keepalive enquanto houver perfis do shard a abrir.
        const ttl0 = Math.max(60_000, Number(process.env.OPEN_ALL_LOCK_TTL_MS || (2 * 60 * 1000)) || (2 * 60 * 1000));
        const lk = provisionLock.tryAcquire({ owner: lockOwner, ttlMs: ttl0, meta: { kind: 'open_all_map', by: op.slice(0, 120) } });
        if (!lk || !lk.ok) {
          const curLock = lk && lk.lock ? lk.lock : null;
          const curOwner = curLock && curLock.owner ? String(curLock.owner) : '';
          const curKind = (curLock && curLock.meta && curLock.meta.kind) ? String(curLock.meta.kind) : '';
          const isOpenAllLock = !!(curOwner && /^open_all_map:/i.test(curOwner)) || (curKind === 'open_all_map');

          // Idempotência enterprise: se já existe um open_all em andamento, NÃO devolver erro.
          // Isso evita “nada aconteceu” + 2º clique virar falha.
          if (lk && lk.error === 'busy' && isOpenAllLock && curOwner) {
            try {
              const desiredNow = fileStore.readJsonSafe(fileStore.desiredPath, { perfis: {} }) || {};
              const oa = (desiredNow && desiredNow._openAll && typeof desiredNow._openAll === 'object') ? desiredNow._openAll : null;
              const oaActive = !!(oa && oa.active === true);
              const oaOwner = oa ? String(oa.lockOwner || oa.op || '') : '';
              if (oaActive && oaOwner && oaOwner === curOwner) {
                try {
                  if (require('./cellLifecycle.js').isCellsStopped()) {
                    return res.json({ ok: false, error: 'cells_stopped', alreadyRunning: false });
                  }
                } catch {}
                try { require('./bootIntent.js').clearHumanHold({ by: op }); } catch {}
                return res.json({
                  ok: true,
                  alreadyRunning: true,
                  lockOwner: curOwner,
                  sinceMs: Number(curLock && curLock.sinceMs || 0) || 0,
                  untilMs: Number(curLock && curLock.untilMs || 0) || 0
                });
              }

              // Stale recovery (safe): lock open_all_map existe mas desired._openAll não está ativo
              // (ou aponta para outro owner) => liberar e tentar novamente 1x.
              try { provisionLock.release({ force: true }); } catch {}
              const lk2 = provisionLock.tryAcquire({ owner: lockOwner, ttlMs: ttl0, meta: { kind: 'open_all_map', by: op.slice(0, 120) } });
              if (!lk2 || !lk2.ok) {
                const curOwner2 = lk2 && lk2.lock && lk2.lock.owner ? String(lk2.lock.owner) : curOwner;
                return res.json({ ok: false, error: `open_all_lock_busy${curOwner2 ? ` owner=${curOwner2}` : ''}` });
              }
            } catch {}
          }

          return res.json({ ok: false, error: `open_all_lock_busy${curOwner ? ` owner=${curOwner}` : ''}` });
        }
      } catch (e) {
        return res.json({ ok: false, error: `open_all_lock_error ${(e && e.message) || String(e)}` });
      }

      }

      const startedGen = readEncerrarGen(fileStore);
      if (isAutomaticOpenAllOperator(op)) {
        let holdStop = false;
        try {
          const hold = require('./bootIntent.js').readHumanHold();
          holdStop = !!(hold && hold.active && String(hold.reason || '') === 'stop_workers');
        } catch {}
        let latch = false;
        try { latch = require('./cellLifecycle.js').isCellsStopped(); } catch {}
        if (holdStop || latch) {
          try { releaseOpenAllLock(); } catch {}
          return res.json({ ok: false, error: 'human_hold_stop_workers' });
        }
      }

      const perfisArr = fileStore.loadPerfisJson() || [];

      // Flags terminais (ban / 2FA): Abrir Todos IGNORA — não entram na fila, não recebem active=true.
      // Flags não-terminais continuam sendo limpas/revalidadas na abertura (worker/probe).
      const eligibleNames = [];
      const skippedTerminal = [];
      const cadastroDesired=fileStore.readJsonSafe(fileStore.desiredPath,{perfis:{}});
      for (const p of perfisArr) {
        if (!p || !p.nome) continue;
        const nome = String(p.nome);
        const provisioning=cadastroDesired?.perfis?.[nome];
        let terminal = provisioning?.provisioningPending===true?'account_configure_pending':['blocked','failed'].includes(provisioning?.provisioningResult?.state)?'account_configure_'+provisioning.provisioningResult.state+':'+provisioning.provisioningResult.reason:null;
        try {
          const man = await manifestStore.read(nome).catch(() => null);
          const f = (man && man.accountFlags) ? man.accountFlags : {};
          if (f.banned === true) terminal = 'banned';
          else if (f.twoFactor === true) terminal = 'two_factor';
          else if (f.marketplaceDisabled === true) terminal = 'marketplace_disabled';
          else if (f.captchaCheckpoint === true) terminal = 'captcha_checkpoint';
          else if(require('./terminalAccountPolicy').reason(f))terminal=require('./terminalAccountPolicy').reason(f);
        } catch {}
        if (terminal) skippedTerminal.push({ nome, reason: terminal });
        else eligibleNames.push(nome);
      }

      // 1) PASSO ATÔMICO: desired.active=true só para elegíveis (não suspensas/2FA).
      // Se Encerrar ganhou a corrida (_encerrarGen mudou), este write aborta — não religa fila.
      try {
      await fileStore.withDesiredFileLockUpdate(desired => {
        if (Number(desired._encerrarGen || 0) !== startedGen) {
          const err = new Error('cancelled_by_encerrar');
          err.code = 'cancelled_by_encerrar';
          throw err;
        }
        desired._cellsStopped = false;
        try { fileStore.clearBootStartClosedOnOpen(desired, op); } catch {}
        desired.perfis = desired.perfis || {};
        // Sequencer global de abertura (ordem do dashboard/perfis.json):
        // - um único perfil "inFlight" por vez, para o usuário acompanhar.
        // - workers coordenam via desired.json (cross-process).
        const batchNames=independentProxy?[...new Set([...eligibleNames,...Object.keys(cadastroDesired.perfis||{}).filter(n=>cadastroDesired.perfis[n]?.provisioningPending&&!cadastroDesired.perfis[n]?.humanHold)])]:eligibleNames;
        const queueDone = batchNames.length === 0;
        desired._openAll = {
          active: !queueDone,
          mode: independentProxy ? 'proxy_bootstrap' : 'mapped',
          startedAt: Date.now(),
          doneAt: queueDone ? Date.now() : undefined,
          idx: 0,
          queue: batchNames.slice(),
          skippedTerminal: skippedTerminal.slice(0, 120),
          skippedTerminalCount: skippedTerminal.length,
          inFlight: null,
          inFlightAt: 0,
          inFlightBy: null,
          op: lockOwner,
          lockOwner,
          by: String(op || 'bulk_open_all').slice(0, 120)
        };
        // Autopilot "Tudo aberto" (também respeita terminais no nurse enforce)
        desired._autoOpen = desired._autoOpen || {};
        desired._autoOpen.enabled = true;
        desired._autoOpen.changedAt = Date.now();
        desired._autoOpen.changedBy = String(op || 'bulk_open_all').slice(0, 120);

        const eligibleSet = new Set(eligibleNames);
        for (const p of perfisArr) {
          if (!p || !p.nome) continue;
          const nome = p.nome;
          if (cadastroDesired.perfis?.[nome]?.provisioningPending === true || ['blocked','failed'].includes(cadastroDesired.perfis?.[nome]?.provisioningResult?.state)) continue;
          if (eligibleSet.has(nome)) {
            desired.perfis[nome] = {
              ...(desired.perfis[nome] || {}),
              active: true,
              // Durante mapeamento, manter Virtus pausado.
              // O probe decide quais ficam virtus='on' (ok), mas o provision_lock segura a execução até o fim.
              virtus: independentProxy ? 'on' : 'off',
              humanHold: false
            };
          } else {
            // Terminal: permanece fechada; não compete com pending/keepalive do open-all.
            desired.perfis[nome] = {
              ...(desired.perfis[nome] || {}),
              active: false,
              virtus: 'off',
              humanHold: false
            };
          }
        }
        return desired;
      }, { resumeCells: true });
      } catch (eWrite) {
        if (/cancelled_by_encerrar/.test(String((eWrite && eWrite.code) || (eWrite && eWrite.message) || ''))) {
          try { releaseOpenAllLock(); } catch {}
          return res.json({ ok: false, error: 'cancelled_by_encerrar' });
        }
        throw eWrite;
      }

      if (readEncerrarGen(fileStore) !== startedGen) {
        try { releaseOpenAllLock(); } catch {}
        return res.json({ ok: false, error: 'cancelled_by_encerrar' });
      }

      try { require('./cellLifecycle.js').setCellsStopped(false); } catch {}
      try { require('./bootIntent.js').clearHumanHold({ by: op }); } catch {}
      try {
        if (workerClient && typeof workerClient.resumeAfterStop === 'function') workerClient.resumeAfterStop();
      } catch {}
      try {
        if (workerClient && typeof workerClient.ensureCellsRunning === 'function') {
          const woke = await workerClient.ensureCellsRunning('open_all_24h');
          if (!woke || woke.ok !== true) {
            try { logger.warn('[API][open-all] células não nasceram', { error: woke && woke.error }); } catch {}
          }
        }
      } catch (eEnsure) {
        try { logger.warn('[API][open-all] ensure cells falhou', { error: (eEnsure && eEnsure.message) || String(eEnsure) }); } catch {}
      }
      if (readEncerrarGen(fileStore) !== startedGen) {
        try { require('./cellLifecycle.js').setCellsStopped(true); } catch {}
        try {
          if (workerClient && typeof workerClient.haltRespawn === 'function') workerClient.haltRespawn();
          else if (workerClient && typeof workerClient.beginStop === 'function') workerClient.beginStop();
        } catch {}
        try { releaseOpenAllLock(); } catch {}
        return res.json({ ok: false, error: 'cancelled_by_encerrar' });
      }

      let clusterReshuffle = null;
      try {
        if (!independentProxy && workerClient && typeof workerClient.reshuffleFairIfIdle === 'function') {
          clusterReshuffle = await workerClient.reshuffleFairIfIdle('open_all_24h');
        }
      } catch (eReshuffle) {
        clusterReshuffle = { ok: false, reshuffled: false, error: (eReshuffle && eReshuffle.message) || String(eReshuffle) };
        try { logger.warn('[API][open-all] fair reshuffle falhou; abre no mapa atual', { error: clusterReshuffle.error }); } catch {}
      }

      // Se não há ninguém elegível, libera o lock imediatamente (missão concluída: nada a abrir).
      if (eligibleNames.length === 0) {
        try { releaseOpenAllLock(); } catch {}
        try {
          provisionAudit.append({
            ts: Date.now(),
            event: 'open_all_skip_all_terminal',
            skippedTerminalCount: skippedTerminal.length,
            skippedTerminal: skippedTerminal.slice(0, 60)
          });
        } catch {}
        try { require('./bootIntent.js').clearHumanHold({ by: op }); } catch {}
        return res.json({
          ok: true,
          total: 0,
          skippedTerminal: skippedTerminal.length,
          lockOwner,
          done: true
        });
      }

      // LOG por perfil: bulk open (só elegíveis)
      for (const nome of eligibleNames) {
        try {
          await issues.append(nome, 'mil_action', 'bulk_open_all');
        } catch {}
      }
      for (const s of skippedTerminal) {
        try {
          await issues.append(s.nome, 'mil_action', `bulk_open_all_skipped_${s.reason || 'terminal'}`);
        } catch {}
      }
      try {
        provisionAudit.append({
          ts: Date.now(),
          event: 'open_all_started',
          total: eligibleNames.length,
          skippedTerminalCount: skippedTerminal.length,
          lockOwner: String(lockOwner || ''),
          clusterReshuffled: !!(clusterReshuffle && clusterReshuffle.reshuffled),
          clusterReshuffleNodes: clusterReshuffle && clusterReshuffle.nodes ? clusterReshuffle.nodes : null
        });
      } catch {}
      try {
        require('./indexLifecycle.js').append('ui_open_all', {
          total: eligibleNames.length,
          skippedTerminalCount: skippedTerminal.length
        });
      } catch {}

      // 2) Ack rápido (ULTRA enterprise) + sequência estrita:
      // - Não manter o HTTP pendurado.
      // - NÃO iniciar activates em paralelo aqui.
      // A abertura real fica 100% a cargo do NURSE tick (que já tem MAX_OPEN_CONCURRENCY=1),
      // garantindo: Messenger OK -> Robe OK/erro -> próximo.
      try { require('./bootIntent.js').clearHumanHold({ by: op }); } catch {}
      return res.json({
        ok: true,
        total: eligibleNames.length,
        skippedTerminal: skippedTerminal.length,
        lockOwner,
        clusterReshuffle
      });

    } catch (e) {
      // Se falhou após adquirir o lock, liberar (best-effort).
      try { if (lockOwner) releaseOpenAllLock(); } catch {}
      return res.json({ ok: false, error: (e && e.message) || String(e) });
    }
  });

  // ========== ENDPOINT: ligar/desligar autopilot "Tudo aberto" ==========
  app.post('/api/perfis/auto-open', async (req, res) => {
    try {
      const op = String(req.headers['x-operator'] || 'auto_open_toggle').slice(0, 120);
      const enabled = (req && req.body && typeof req.body.enabled !== 'undefined')
        ? !!req.body.enabled
        : null;
      if (enabled === null) return res.json({ ok: false, error: 'enabled_required' });

      await fileStore.withDesiredFileLockUpdate((d) => {
        d = d || {};
        d._autoOpen = d._autoOpen || {};
        d._autoOpen.enabled = enabled;
        d._autoOpen.changedAt = Date.now();
        d._autoOpen.changedBy = op;
        return d;
      });
      try { provisionAudit.append({ ts: Date.now(), event: 'auto_open_toggle', enabled, by: op }); } catch {}
      return res.json({ ok: true, enabled });
    } catch (e) {
      return res.json({ ok: false, error: (e && e.message) || String(e) });
    }
  });

  // ========== ENDPOINT CANÔNICO: fechar todos (robusto) ==========
  // Fecha TODOS os navegadores (active=false) de forma sequencial, com retries leves.
  // Importante: isso é usado tanto pelo painel quanto por comandos remotos (`close_all`).
  app.post('/api/perfis/close-all/cancel', async (req, res) => {
    try {
      const by = String(req.headers && (req.headers['x-operator'] || req.headers['X-Operator']) || 'unknown').slice(0, 180);
      const rr = opsState.requestCancel('close_all', { reason: `ui_refresh_cancel:${by}` });
      try { provisionAudit.append({ ts: Date.now(), event: 'close_all_cancel_requested', by, ok: !!(rr && rr.ok), reason: rr && rr.cancelReason ? rr.cancelReason : null }); } catch {}
      return res.json({ ok: true, result: rr || null });
    } catch (e) {
      return res.json({ ok: false, error: (e && e.message) || String(e) });
    }
  });

  app.post('/api/perfis/close-all', async (req, res) => {
    const issues = require('./issues.js');
    const lockOwner = `close_all:${Date.now()}`;
    try {
      const by = String(req.headers && (req.headers['x-operator'] || req.headers['X-Operator']) || 'unknown');
      try {
        provisionAudit.append({
          event: 'close_all_api_called',
          by,
          lockOwner,
          ip: (req && (req.ip || (req.socket && req.socket.remoteAddress))) ? String(req.ip || req.socket.remoteAddress) : null
        });
      } catch {}
      // Enterprise: durante close_all, bloquear reaberturas automáticas (nurseTick) e qualquer activate concorrente.
      // Reusa o provisionLock (cross-process) para garantir isolamento real.
      try {
        // Prioridade máxima: se existir lock ativo (ex.: open_all_map/login_remediate),
        // o close_all deve PREEMPTAR (o usuário quer “fechar agora”).
        try { provisionLock.release({ force: true }); } catch {}
        const lk = provisionLock.tryAcquire({ owner: lockOwner, ttlMs: 12 * 60 * 1000, meta: { kind: 'close_all', by: String(by || '').slice(0, 120) } });
        if (!lk || !lk.ok) {
          const curOwner = lk && lk.lock && lk.lock.owner ? String(lk.lock.owner) : '';
          return res.json({ ok: false, error: `close_all_lock_busy${curOwner ? ` owner=${curOwner}` : ''}` });
        }
      } catch (e) {
        return res.json({ ok: false, error: `close_all_lock_error ${(e && e.message) || String(e)}` });
      }

      const perfisArr = fileStore.loadPerfisJson() || [];
      try {
        provisionAudit.append({ event: 'close_all_targets', by, lockOwner, total: perfisArr.length, names: perfisArr.map(p => p && p.nome).filter(Boolean).slice(0, 300) });
      } catch {}
      opsState.begin('close_all', { total: perfisArr.length, done: 0, ok: 0, fail: 0, current: null });

      // 1) PASSO ATÔMICO: seta active:false, virtus:'off', humanHold:false em todos (Fechar = limpo).
      await fileStore.withDesiredFileLockUpdate(desired => {
        desired.perfis = desired.perfis || {};
        // Se houver sessão open-all pendurada, encerrar aqui (close_all tem prioridade).
        if (desired._openAll && desired._openAll.active === true) {
          desired._openAll = {
            ...(desired._openAll || {}),
            active: false,
            cancelledAt: Date.now(),
            cancelledReason: 'close_all'
          };
        }
        // NOVO: desligar autopilot "Tudo aberto"
        desired._autoOpen = desired._autoOpen || {};
        desired._autoOpen.enabled = false;
        desired._autoOpen.changedAt = Date.now();
        desired._autoOpen.changedBy = String(by || 'close_all').slice(0, 120);
        for (const p of perfisArr) {
          if (!p || !p.nome) continue;
          const nome = p.nome;
          desired.perfis[nome] = {
            ...(desired.perfis[nome] || {}),
            active: false,
            virtus: 'off',
            humanHold: false
          };
        }
        return desired;
      });

      // 2) Loop de fechamento (sequencial + retry) para garantir 110%
      const results = [];
      let okCount = 0;
      let failCount = 0;
      for (const p of perfisArr) {
        if (opsState.isCancelRequested('close_all')) {
          try { provisionAudit.append({ ts: Date.now(), event: 'close_all_cancelled_midway', by, lockOwner, done: results.length, ok: okCount, fail: failCount }); } catch {}
          break;
        }
        const nome = p && p.nome;
        if (!nome) continue;
        let okDeactivate = false;
        let err = null;
        opsState.update('close_all', { current: nome });
        for (let attempt = 1; attempt <= 2; attempt++) {
          try {
            const r = await workerClient.sendWorkerCommand('deactivate', { nome, reason: 'close_all' }, { timeoutMs: 90000 });
            okDeactivate = !!(r && r.ok);
            if (okDeactivate) break;
            err = (r && r.error) ? String(r.error) : 'deactivate_failed';
          } catch (e) {
            err = (e && e.message) || String(e);
          }
          // pequeno respiro para não estressar o Chrome/FB
          await new Promise(r => setTimeout(r, 1200));
        }
        if (okDeactivate) okCount++; else failCount++;
        results.push({ nome, deactivate: okDeactivate, error: err || null });
        opsState.update('close_all', { done: results.length, ok: okCount, fail: failCount });
        // respiro (reduz flapping/CPU)
        await new Promise(r => setTimeout(r, 500));
      }

      try { await issues.append('system', 'mil_action', `bulk_close_all total=${perfisArr.length} ok=${okCount} fail=${failCount}`); } catch {}
      const cancelled = opsState.isCancelRequested('close_all');
      opsState.finish('close_all', { total: perfisArr.length, done: results.length, ok: okCount, fail: failCount, current: null, success: (!cancelled && failCount === 0), cancelled: !!cancelled });
      return res.json({ ok: (!cancelled && failCount === 0), cancelled: !!cancelled, total: perfisArr.length, done: results.length, okCount, failCount, results });
    } catch (e) {
      try { opsState.finish('close_all', { success: false, error: (e && e.message) || String(e), current: null }); } catch {}
      return res.json({ ok: false, error: (e && e.message) || String(e) });
    } finally {
      try { provisionLock.release({ owner: lockOwner }); } catch {}
    }
  });

  // Renovação desacoplada: endpoint fused renew-then-close removido.
  // Use marketplaceRenew (config) + pós-publish Robe / overlay manual.
  app.post('/api/perfis/renew-then-close', async (req, res) => {
    try {
      provisionAudit.append({
        ts: Date.now(),
        event: 'renew_then_close_removed',
        by: String(req.headers && (req.headers['x-operator'] || req.headers['X-Operator']) || 'unknown').slice(0, 120)
      });
    } catch {}
    return res.status(410).json({
      ok: false,
      error: 'renew_then_close_removed',
      message: 'Renovação foi desacoplada do fechar/abrir. Use marketplaceRenew no Config do Servidor.'
    });
  });

  // ====== PATCH — trocar cidade do perfil (atômico + apply em runtime) ======
  app.patch('/api/perfis/:nome/cidade', async (req, res) => {
    const nome = req.params.nome;
    const { novaCidade } = req.body || {};
    const op = String(req.headers['x-operator'] || 'unknown');

    try {
      if (!nome) return res.json({ ok:false, error:'nome ausente' });

      if (!novaCidade || typeof novaCidade !== 'string' || !novaCidade.trim()) {
        return res.json({ ok:false, error:'novaCidade ausente' });
      }

      assertPerfilExists(fileStore, nome);

      const countryGeo = require('./countryGeo.js');
      const canonicalCity = countryGeo.findCanonicalCity(novaCidade);
      if (!canonicalCity) {
        return res.json({ ok: false, error: 'cidade_fora_do_pais' });
      }
      const coords = countryGeo.getCoords(canonicalCity);
      if (!coords || !coords.latitude || !coords.longitude) {
        return res.json({ ok:false, error:'cidade_sem_coordenadas' });
      }
      const novaCidadeOk = canonicalCity;

      // Leitura de perfis.json e manifest
      const perfisArr = fileStore.loadPerfisJson();
      const idx = perfisArr.findIndex(p => p && p.nome === nome);

      if (idx < 0) return res.json({ ok:false, error:'perfil inexistente' });

      const oldCidade = perfisArr[idx].cidade || '';

      if (oldCidade === novaCidadeOk) {
        await issues.append(nome, 'mil_action', `admin_update_city_noop old=${oldCidade||''}`);
        return res.json({ ok:true, changed:false });
      }

      // 1) Atualiza manifest primeiro (fonte de verdade para flows)
      await manifestStore.update(nome, (m) => {
        m = m || {};
        m.cidade = String(novaCidadeOk);
        const extras = Array.isArray(m.cidadesExtras) ? m.cidadesExtras : [];
        m.cidadesExtras = extras
          .map(c => String(c || '').trim())
          .filter(Boolean)
          .filter((c, i, arr) => c !== String(novaCidadeOk) && arr.findIndex(x => String(x).toLocaleLowerCase('pt-BR') === String(c).toLocaleLowerCase('pt-BR')) === i);
        const cycle = m.postCityCycle && typeof m.postCityCycle === 'object' ? m.postCityCycle : null;
        if (cycle) {
          delete cycle.order;
          delete cycle.idx;
          cycle.updatedAt = Date.now();
          m.postCityCycle = cycle;
        }
        return m;
      });

      // 2) Atualiza perfis.json (baseline do status e UI) — serializado/atômico
      const wr2 = fileStore.withPerfisFileLockUpdate((arr) => {
        const next = Array.isArray(arr) ? arr.slice() : [];
        const i2 = next.findIndex(p => p && p.nome === nome);
        if (i2 >= 0) next[i2] = Object.assign({}, next[i2], { cidade: String(novaCidadeOk) });
        return next;
      }, { caller: 'api_perfis_update_city', reason: `update_city:${nome}` });
      if (!wr2 || wr2.ok === false) {
        return res.json({ ok: false, error: (wr2 && wr2.error) ? String(wr2.error) : 'perfis_write_failed' });
      }

      await issues.append(nome, 'mil_action', `admin_update_city from="${oldCidade||''}" to="${novaCidadeOk}" by=${op}`);

      // 3) Se navegador está ativo, aplica geolocalização imediatamente
      let applied = false;
      try {
        const st = await workerClient.sendWorkerCommand('apply-city', { nome }, { timeoutMs: 12000 });
        applied = !!(st && st.ok);
        if (applied) await issues.append(nome, 'mil_action', `admin_update_city_apply_runtime coords=${coords.latitude},${coords.longitude}`);
        else await issues.append(nome, 'mil_action', `admin_update_city_apply_runtime_failed`);
      } catch (e) {
        await issues.append(nome, 'mil_action', `admin_update_city_apply_runtime_error ${e && e.message || e}`);
      }

      return res.json({ ok:true, changed:true, applied });

    } catch (e) {
      await issues.append(nome || 'system', 'mil_action', `admin_update_city_ERROR ${e && e.message || e}`);
      return res.json({ ok:false, error: e && e.message || String(e) });
    }
  });

  // ====== PATCH — cidades extras de postagem (mantém cidade principal intacta) ======
  app.patch('/api/perfis/:nome/cidades-extras', async (req, res) => {
    const nome = req.params.nome;
    const op = String(req.headers['x-operator'] || 'unknown');
    const input = req.body && Array.isArray(req.body.cidadesExtras) ? req.body.cidadesExtras : [];
    try {
      if (!nome) return res.json({ ok: false, error: 'nome ausente' });
      assertPerfilExists(fileStore, nome);

      const utils = require('./utils.js');
      const perfisArr = fileStore.loadPerfisJson();
      const idx = perfisArr.findIndex(p => p && p.nome === nome);
      if (idx < 0) return res.json({ ok: false, error: 'perfil inexistente' });
      const cidadePrincipal = String(perfisArr[idx].cidade || '').trim();
      if (!cidadePrincipal) return res.json({ ok: false, error: 'cidade_principal_ausente' });

      const seen = new Set();
      const extras = [];
      for (const raw of input) {
        const c = String(raw || '').trim();
        if (!c) continue;
        if (c === cidadePrincipal) continue;
        const k = c.toLocaleLowerCase('pt-BR');
        if (seen.has(k)) continue;
        const countryGeo = require('./countryGeo.js');
        if (!countryGeo.isKnownCity(c) || !countryGeo.getCoords(c)) {
          return res.json({ ok: false, error: 'cidade_extra_sem_coordenadas', cidade: c });
        }
        const coords = countryGeo.getCoords(c);
        if (!coords || !coords.latitude || !coords.longitude) {
          return res.json({ ok: false, error: 'cidade_extra_sem_coordenadas', cidade: c });
        }
        seen.add(k);
        extras.push(c);
      }

      await manifestStore.update(nome, (m) => {
        m = m || {};
        m.cidadesExtras = extras.slice(0);
        const cycle = m.postCityCycle && typeof m.postCityCycle === 'object' ? m.postCityCycle : null;
        if (cycle) {
          delete cycle.order;
          delete cycle.idx;
          cycle.updatedAt = Date.now();
          m.postCityCycle = cycle;
        }
        return m;
      });

      await issues.append(
        nome,
        'mil_action',
        `admin_update_extra_cities by=${op} count=${extras.length} principal="${cidadePrincipal}"`
      );
      return res.json({ ok: true, cidadesExtras: extras, count: extras.length });
    } catch (e) {
      try { await issues.append(nome || 'system', 'mil_action', `admin_update_extra_cities_ERROR ${e && e.message || e}`); } catch {}
      return res.json({ ok: false, error: (e && e.message) || String(e) });
    }
  });
};
