// index.js (main do projeto, pasta principal)
require('./scripts/v8HeapGuard.js').assertEnterpriseHeap();
const express = require('express');
const path = require('path');
const cors = require('cors');
// const bodyParser = require('body-parser'); // Não é necessário, pois estamos usando express.json/express.urlencoded
const open = require('open'); // <-- adicione/mova isso aqui!
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');

// Inclua o logger imediatamente após os requires principais
const logger = require('./scripts/logger.js');
const {
  forensicLog,
  rotateForensicLogs24h,
  getActiveForensicLogPath,
} = require('./scripts/forensicLogger.js');
try { require('./scripts/indexLifecycle.js').install({ role: 'index' }); } catch {}
try { require('./scripts/processDiagnostics.js').install({ role: 'index' }); } catch {}

/**
 * =========================
 * BACKUP AUTO (enterprise)
 * =========================
 * Snapshot local e leve para rollback rápido (sem depender só de Git/Timeline).
 * - Default: habilitado
 * - Intervalo: CONVENIENTE_AUTO_BACKUP_INTERVAL_MIN (default 30)
 * - Retenção:  CONVENIENTE_AUTO_BACKUP_KEEP (default 96)
 */
function startAutoBackupConveniente() {
  try {
    if (String(process.env.CONVENIENTE_AUTO_BACKUP_DISABLE || '').trim() === '1') return;
    const intervalMin = Math.max(5, Math.min(720, Number(process.env.CONVENIENTE_AUTO_BACKUP_INTERVAL_MIN || 30) || 30));
    const keep = Math.max(10, Math.min(500, Number(process.env.CONVENIENTE_AUTO_BACKUP_KEEP || 96) || 96));

    const ROOT = __dirname;
    // P1 guardrail: não travar o processo principal com IO síncrono pesado.
    // O snapshot roda em processo separado (subprocess) e sai ao terminar.
    const { spawn } = require('child_process');
    const workerPath = path.join(ROOT, 'scripts', 'autoBackupWorker.js');

    const spawnSnapshot = () => {
      try {
        const child = spawn(process.execPath, require('./scripts/v8HeapGuard.js').spawnArgs([workerPath, '--root', ROOT, '--keep', String(keep)]), {
          stdio: 'ignore',
          windowsHide: true,
          detached: true
        });
        try { child.unref(); } catch {}
      } catch {}
    };

    setTimeout(() => { try { spawnSnapshot(); } catch {} }, 2500);
    setInterval(() => { try { spawnSnapshot(); } catch {} }, intervalMin * 60 * 1000).unref?.();
  } catch {}
}

// Bootstrap opcional: instalar task/serviço no Windows
// IMPORTANTE: se estiver em modo bootstrap e CT_BOOTSTRAP_EXIT=1, o bootstrap pode encerrar o processo.
// Para não iniciar cluster/HTTP “à toa”, aguardamos o bootstrap antes do resto do boot.
async function maybeBootstrapService() {
  try {
    const bs = require('./scripts/bootstrapService.js');
    if (bs && typeof bs.boot === 'function') {
      await bs.boot();
    }
  } catch {}
}

// Bootstrap Gate B (token) — modo HTTP stateless (prepara push direto por subdomínios dinâmicos).
// Política operacional atual:
// - NÃO bloquear subida do cluster por falha de bootstrap.
// - Tentar em background de forma resiliente (retry ~1min) até obter bundle completo.
let __gateBRetryTimer = null;
let __gateBInFlight = false;
let __gateBCloudflaredStarted = false;
let __gateBCloudflaredChild = null;
let __gateBCloudflaredRestartTimer = null;
let __gateBCloudflaredLastExit = null;
let __gateBProvisioningPendingUntil = 0;
let __gateBLastForceRefreshAt = 0;
let __gateBLastForceRefreshReason = null;
let __gateBCredentialRefreshNeeded = false;
let __gateBCredentialRefreshReason = null;
let __gateBEdgeProbeTimer = null;
let __gateBEdgeProbeState = {
  consecutiveFailures: 0,
  lastStatus: null,
  lastError: null,
  lastOkAt: null,
  lastForceRefreshAt: null,
  outageSince: null,
  localRecoveryAttempts: 0,
  lastLocalRecoveryAt: null
};
let __gateBRuntime = {
  updatedAt: 0,
  hostId: null,
  bundle: null, // { present, hostFqdn, hasTunnelToken, hasInfraSecret, source, updatedAt }
  bootstrap: null, // { lastAttemptAt, lastOkAt, lastStatus, lastError, lastUrl }
  cloudflared: null // { started, startAt, exePath, spawnError, lastExit }
};

function __gateBRuntimePath() {
  return path.join(__dirname, 'dados', 'gate_b_runtime.json');
}

function __gateBCloudflaredLogPath() {
  return path.join(__dirname, 'dados', 'gate_b_cloudflared.log');
}

function __gateBWriteRuntimeAtomic(nextState) {
  try {
    const p = __gateBRuntimePath();
    try { fs.mkdirSync(path.dirname(p), { recursive: true }); } catch {}
    const tmp = `${p}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(nextState || {}, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, p);
    return true;
  } catch {
    return false;
  }
}

function __gateBUpdateRuntime(patch) {
  try {
    const now = Date.now();
    const base = (__gateBRuntime && typeof __gateBRuntime === 'object') ? __gateBRuntime : {};
    const merged = { ...base, ...(patch && typeof patch === 'object' ? patch : {}) };
    merged.updatedAt = now;
    __gateBRuntime = merged;
    __gateBWriteRuntimeAtomic(merged);
  } catch {}
}

function __isGateBCloudflaredChildAlive() {
  try {
    return !!(__gateBCloudflaredChild && __gateBCloudflaredChild.exitCode == null && __gateBCloudflaredChild.pid);
  } catch {
    return false;
  }
}

function __markGateBCloudflaredStartedFromChild() {
  if (!__isGateBCloudflaredChildAlive()) return false;
  __gateBCloudflaredStarted = true;
  __gateBUpdateRuntime({
    cloudflared: {
      ...((__gateBRuntime && __gateBRuntime.cloudflared) ? __gateBRuntime.cloudflared : {}),
      started: true
    }
  });
  return true;
}

async function maybeBootstrapGateBToken() {
  // Require local: Gate B pode rodar antes do bloco de requires do dashboard (linha ~994).
  const {
    readCtConfig: readCtConfigLocal,
    writeCtConfig: writeCtConfigLocal,
    applyInboundCtConfig
  } = require('./scripts/ctConfig.js');
  const DATA_DIR = path.join(__dirname, 'dados');
  const HOSTID_PATH = path.join(DATA_DIR, '.telemetry_hostid');
  const BUNDLE_PATH = path.join(DATA_DIR, 'gate_b_bundle.json');
  const notifyGateBReady = (attempt = 0) => {
    try {
      const fn = global.__serverEventBridgeTick;
      if (typeof fn === 'function') {
        Promise.resolve(fn('gate_b_ready')).catch(() => {});
        return;
      }
      if (attempt >= 10) return;
      const t = setTimeout(() => notifyGateBReady(attempt + 1), 1000);
      try { t.unref?.(); } catch {}
    } catch {}
  };
  // URL de bootstrap (pode ser sobrescrita por env).
  // Importante:
  // - NÃO depender de redirects 302 (POST pode virar GET automaticamente).
  // - Preferir subdomínio "api." pois não intercepta 503 em HTML ("Reconectando").
  const BOOTSTRAP_URL = String(
    process.env.CONVENIENTE_CT_BOOTSTRAP_URL ||
    process.env.CT_BOOTSTRAP_URL ||
    'https://api.convenientetecnologia.com/api/edge/bootstrap'
  ).trim();
  const ensureCtBaseFromBootstrapUrl = () => {
    try {
      const current = readCtConfigLocal();
      if (String(current && current.ctBaseUrl || '').trim()) return true;
      let ctBaseUrl = '';
      try {
        const u = new URL(BOOTSTRAP_URL);
        ctBaseUrl = `${u.protocol}//${u.host}`;
      } catch {}
      if (!ctBaseUrl) return false;
      const wr = writeCtConfigLocal({ ctBaseUrl });
      if (!wr || wr.ok !== true) throw new Error((wr && wr.error) || 'write_ct_config_failed');
      const confirmed = readCtConfigLocal();
      return !!String(confirmed && confirmed.ctBaseUrl || '').trim();
    } catch (e) {
      try { logger.warn('[GATE_B][BOOTSTRAP] ctBaseUrl local persist fail', { error: (e && e.message) || String(e) }); } catch {}
      return false;
    }
  };
  const BOOTSTRAP_SECRET = String(process.env.CONVENIENTE_BOOTSTRAP_SECRET || '').trim();
  const EDGE_PROBE_ENABLED = String(process.env.GATE_B_EDGE_PROBE_ENABLED || '1').trim() !== '0';
  const EDGE_PROBE_INTERVAL_MS = Math.max(15000, Number(process.env.GATE_B_EDGE_PROBE_INTERVAL_MS || 45000) || 45000);
  const EDGE_PROBE_FAIL_THRESHOLD = Math.max(2, Number(process.env.GATE_B_EDGE_PROBE_FAIL_THRESHOLD || 3) || 3);
  const EDGE_FORCE_REFRESH_COOLDOWN_MS = Math.max(60000, Number(process.env.GATE_B_FORCE_REFRESH_COOLDOWN_MS || 600000) || 600000);
  const EDGE_LOCAL_RECOVERY_COOLDOWN_MS = Math.max(15000, Number(process.env.GATE_B_EDGE_LOCAL_RECOVERY_COOLDOWN_MS || 120000) || 120000);
  const EDGE_LOCAL_RECOVERY_MAX_ATTEMPTS = Math.max(1, Number(process.env.GATE_B_EDGE_LOCAL_RECOVERY_MAX_ATTEMPTS || 3) || 3);
  const EDGE_FORCE_ON_PROLONGED_OUTAGE_MS = Math.max(120000, Number(process.env.GATE_B_EDGE_FORCE_ON_PROLONGED_OUTAGE_MS || 600000) || 600000);
  const FORCE_REFRESH_MIN_INTERVAL_MS = Math.max(120000, Number(process.env.GATE_B_FORCE_REFRESH_MIN_INTERVAL_MS || 1800000) || 1800000);
  const FORCE_REFRESH_BOOT_GRACE_MS = Math.max(0, Number(process.env.GATE_B_FORCE_REFRESH_BOOT_GRACE_MS || 30000) || 30000);
  const gateBBootAt = Date.now();

  const isTruthy = (v) => {
    const s = String(v == null ? '' : v).trim().toLowerCase();
    return v === true || s === '1' || s === 'true' || s === 'yes';
  };

  const readHostId = () => {
    try {
      if (!fs.existsSync(HOSTID_PATH)) return '';
      return String(fs.readFileSync(HOSTID_PATH, 'utf8') || '').trim();
    } catch {
      return '';
    }
  };
  const getOrCreateHostId = () => {
    try {
      const existing = readHostId();
      if (existing) return existing;
      try { fs.mkdirSync(DATA_DIR, { recursive: true }); } catch {}
      const id = (crypto && typeof crypto.randomUUID === 'function')
        ? crypto.randomUUID()
        : crypto.randomBytes(16).toString('hex');
      fs.writeFileSync(HOSTID_PATH, String(id) + '\n', 'utf8');
      return String(id);
    } catch {
      try { return crypto.randomBytes(16).toString('hex'); } catch { return String(Date.now()); }
    }
  };

  const readBundle = () => {
    try {
      if (!fs.existsSync(BUNDLE_PATH)) return null;
      const raw = String(fs.readFileSync(BUNDLE_PATH, 'utf8') || '').trim();
      const parsed = raw ? JSON.parse(raw) : null;
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  };

  const sanitizeBundleForCurrentHost = (bundle, currentHostId) => {
    try {
      const b = bundle && typeof bundle === 'object' ? bundle : null;
      if (!b) return null;
      const hostId = String(currentHostId || '').trim().toLowerCase();
      if (!hostId) return b;
      const hf = String(b.hostFqdn || '').trim().toLowerCase();
      if (!hf) return b;
      const expectedPrefix = `${hostId}.`;
      if (hf.startsWith(expectedPrefix)) return b;
      try {
        logger.warn('[GATE_B][BOOTSTRAP] bundle legado incompatível com host atual; descartando cache local', {
          hostId: currentHostId,
          bundleHostFqdn: b.hostFqdn
        });
      } catch {}
      return null;
    } catch {
      return null;
    }
  };

  const writeBundleAtomic = (bundle) => {
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    } catch {}
    const tmp = `${BUNDLE_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(bundle, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, BUNDLE_PATH);
  };

  const stopCloudflaredChild = () => {
    try {
      const child = __gateBCloudflaredChild;
      if (!child || child.exitCode != null) return false;
      try { child.kill('SIGTERM'); } catch {}
      __gateBCloudflaredChild = null;
      __gateBCloudflaredStarted = false;
      return true;
    } catch {
      return false;
    }
  };

  const readCloudflaredTail = (maxLines = 6) => {
    try {
      const p = __gateBCloudflaredLogPath();
      if (!fs.existsSync(p)) return [];
      const raw = String(fs.readFileSync(p, 'utf8') || '');
      const lines = raw.split(/\r?\n/).map((s) => String(s || '').trim()).filter(Boolean);
      return lines.slice(-Math.max(1, Number(maxLines || 6) || 6));
    } catch {
      return [];
    }
  };

  const __canAttemptForceRefresh = (reason) => {
    const now = Date.now();
    if (now - gateBBootAt < FORCE_REFRESH_BOOT_GRACE_MS) {
      return { ok: false, blockedBy: 'boot_grace', waitMs: Math.max(0, FORCE_REFRESH_BOOT_GRACE_MS - (now - gateBBootAt)) };
    }
    if (__gateBLastForceRefreshAt && (now - __gateBLastForceRefreshAt < FORCE_REFRESH_MIN_INTERVAL_MS)) {
      return { ok: false, blockedBy: 'force_refresh_interval', waitMs: Math.max(0, FORCE_REFRESH_MIN_INTERVAL_MS - (now - __gateBLastForceRefreshAt)) };
    }
    return { ok: true, blockedBy: null, waitMs: 0, reason: String(reason || '').trim() || null };
  };

  const __markForceRefresh = (reason) => {
    __gateBLastForceRefreshAt = Date.now();
    __gateBLastForceRefreshReason = String(reason || '').trim() || null;
    __gateBUpdateRuntime({
      bootstrap: {
        ...( (__gateBRuntime && __gateBRuntime.bootstrap) ? __gateBRuntime.bootstrap : {} ),
        lastForceRefreshAt: __gateBLastForceRefreshAt,
        lastForceRefreshReason: __gateBLastForceRefreshReason
      }
    });
  };

  const __isCredentialInvalidSignal = (line) => {
    const s = String(line || '').toLowerCase();
    if (!s) return false;
    return (
      s.includes('invalid token')
      || s.includes('token is invalid')
      || s.includes('unauthorized')
      || s.includes('authentication failed')
      || s.includes('failed to get tunnel')
      || s.includes('tunnel not found')
      || s.includes('credential') && s.includes('invalid')
    );
  };

  const ensureCloudflaredExe = async () => {
    const preferred = String(process.env.CLOUDFLARED_EXE || '').trim();
    if (preferred) {
      try {
        if (fs.existsSync(preferred)) return preferred;
      } catch {}
    }

    const bundled = 'C:/portas/bin/cloudflared.exe';
    try {
      if (fs.existsSync(bundled)) return bundled;
    } catch {}

    const localDir = path.join(DATA_DIR, 'bin');
    const localExe = path.join(localDir, 'cloudflared.exe');
    try {
      if (fs.existsSync(localExe)) return localExe;
    } catch {}

    // Auto-provisiona o binário (Windows x64). Não depende de npm.
    const url = String(
      process.env.CLOUDFLARED_DOWNLOAD_URL ||
      'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe'
    ).trim();
    try {
      const https = require('https');
      fs.mkdirSync(localDir, { recursive: true });
      const tmp = `${localExe}.tmp`;

      const download = (u, depth = 0) => new Promise((resolve, reject) => {
        if (depth > 5) return reject(new Error('cloudflared_download_redirect_loop'));
        const req = https.get(u, { timeout: 15000 }, (res) => {
          const sc = Number(res.statusCode || 0) || 0;
          const loc = String(res.headers && res.headers.location || '').trim();
          if ([301, 302, 303, 307, 308].includes(sc) && loc) {
            try { res.resume(); } catch {}
            const next = /^https?:\/\//i.test(loc) ? loc : new URL(loc, u).toString();
            return resolve(download(next, depth + 1));
          }
          if (sc < 200 || sc >= 300) {
            try { res.resume(); } catch {}
            return reject(new Error(`cloudflared_download_http_${sc}`));
          }
          const out = fs.createWriteStream(tmp);
          res.pipe(out);
          out.on('finish', () => {
            try { out.close(() => resolve(true)); } catch { resolve(true); }
          });
          out.on('error', reject);
        });
        req.on('timeout', () => {
          try { req.destroy(new Error('cloudflared_download_timeout')); } catch {}
        });
        req.on('error', reject);
      });

      logger.warn('[GATE_B][BOOTSTRAP] baixando cloudflared.exe (auto)', { url });
      await download(url);
      fs.renameSync(tmp, localExe);
      logger.info('[GATE_B][BOOTSTRAP] cloudflared.exe pronto', { path: localExe });
      return localExe;
    } catch (e) {
      try { fs.unlinkSync(`${localExe}.tmp`); } catch {}
      logger.warn('[GATE_B][BOOTSTRAP] falha ao baixar cloudflared.exe (best-effort)', { error: (e && e.message) || String(e) });
      return '';
    }
  };

  let cloudflaredStartInFlight = null;
  const spawnCloudflaredToken = async (token) => {
    if (cloudflaredStartInFlight) return cloudflaredStartInFlight;
    cloudflaredStartInFlight = (async () => {
    try {
      const { spawn } = require('child_process');
      // Não usar "cloudflared" no PATH: queremos caminho determinístico para evitar ENOENT.
      try {
        if (__isGateBCloudflaredChildAlive()) {
          __markGateBCloudflaredStartedFromChild();
          return true;
        }
      } catch {}
      // CIM pode terminar depois do spawn. A limpeza precisa acabar ANTES de
      // criar o conector; caso contrário pode matar o processo recém-criado.
      try {
        await require('./scripts/orphanReaper.js').reapCloudflaredOrphans({
          keepPid: null,
          reason: 'spawn_cloudflared'
        });
      } catch {}
      try {
        if (__isGateBCloudflaredChildAlive()) {
          __markGateBCloudflaredStartedFromChild();
          return true;
        }
      } catch {}
      const candidate = await ensureCloudflaredExe();
      if (!candidate) return false;
      let outFd = null;
      try {
        const logPath = __gateBCloudflaredLogPath();
        try { fs.mkdirSync(path.dirname(logPath), { recursive: true }); } catch {}
        outFd = fs.openSync(logPath, 'a');
      } catch {}
      __gateBUpdateRuntime({
        cloudflared: {
          ...( (__gateBRuntime && __gateBRuntime.cloudflared) ? __gateBRuntime.cloudflared : {} ),
          exePath: String(candidate),
          spawnError: null,
          logPath: __gateBCloudflaredLogPath()
        }
      });
      const args = ['tunnel', 'run', '--token', String(token)];
      // detached+unref = túnel sobrevive à morte do CMD e empilha zumbi a cada boot.
      const child = spawn(candidate, args, {
        stdio: ['ignore', outFd != null ? outFd : 'ignore', outFd != null ? outFd : 'ignore'],
        windowsHide: true,
        detached: false
      });
      try { if (outFd != null) fs.closeSync(outFd); } catch {}
      __gateBCloudflaredChild = child;
      __gateBUpdateRuntime({
        cloudflared: {
          ...( (__gateBRuntime && __gateBRuntime.cloudflared) ? __gateBRuntime.cloudflared : {} ),
          started: true,
          startAt: Date.now(),
          exePath: String(candidate)
        }
      });
      child.once('error', (err) => {
        // CRÍTICO: sem isso, ENOENT vira uncaughtException e mata o master.
        try { logger.warn('[GATE_B][BOOTSTRAP] cloudflared spawn falhou', { error: (err && err.message) || String(err) }); } catch {}
        __gateBUpdateRuntime({
          cloudflared: {
            ...( (__gateBRuntime && __gateBRuntime.cloudflared) ? __gateBRuntime.cloudflared : {} ),
            started: false,
            spawnError: (err && err.message) ? String(err.message) : String(err)
          }
        });
      });
      child.once('exit', (code, signal) => {
        try {
          if (__gateBCloudflaredChild && __gateBCloudflaredChild !== child) {
            try { logger.info('[GATE_B][BOOTSTRAP] cloudflared exit ignorado (nao e o child atual)', { pid: child && child.pid ? child.pid : null }); } catch {}
            return;
          }
        } catch {}
        try {
          __gateBCloudflaredLastExit = { at: Date.now(), code: code == null ? null : Number(code), signal: signal == null ? null : String(signal) };
        } catch {}
        __gateBCloudflaredChild = null;
        __gateBCloudflaredStarted = false;
        const tail = readCloudflaredTail(8);
        const credentialInvalid = tail.some((l) => __isCredentialInvalidSignal(l));
        if (credentialInvalid) {
          __gateBCredentialRefreshNeeded = true;
          __gateBCredentialRefreshReason = 'cloudflared_credential_invalid';
        }
        __gateBUpdateRuntime({
          cloudflared: {
            ...( (__gateBRuntime && __gateBRuntime.cloudflared) ? __gateBRuntime.cloudflared : {} ),
            started: false,
            lastExit: __gateBCloudflaredLastExit || null,
            tail
          },
          bootstrap: {
            ...( (__gateBRuntime && __gateBRuntime.bootstrap) ? __gateBRuntime.bootstrap : {} ),
            credentialRefreshNeeded: __gateBCredentialRefreshNeeded,
            credentialRefreshReason: __gateBCredentialRefreshReason
          }
        });
        try {
          logger.warn('[GATE_B][BOOTSTRAP] cloudflared encerrou; agendando auto-restart', { code: code == null ? null : Number(code), signal: signal == null ? null : String(signal) });
        } catch {}
        try {
          if (__gateBCloudflaredRestartTimer) return;
          const baseWaitMs = Math.max(3000, Number(process.env.GATE_B_CLOUDFLARED_RESTART_MS || 5000) || 5000);
          const inProvisioningWindow = Number(__gateBProvisioningPendingUntil || 0) > Date.now();
          let shouldForceRefreshOnExit = !inProvisioningWindow && __gateBCredentialRefreshNeeded;
          if (shouldForceRefreshOnExit) {
            const gate = __canAttemptForceRefresh(__gateBCredentialRefreshReason || 'cloudflared_credential_invalid');
            if (!gate.ok) {
              shouldForceRefreshOnExit = false;
              try {
                logger.info('[GATE_B][BOOTSTRAP] force_refresh_suprimido', { reason: __gateBCredentialRefreshReason || 'cloudflared_credential_invalid', blockedBy: gate.blockedBy, waitMs: gate.waitMs });
              } catch {}
            }
          }
          const waitMs = inProvisioningWindow
            ? Math.max(baseWaitMs, (Number(__gateBProvisioningPendingUntil || 0) - Date.now()) + 1000)
            : baseWaitMs;
          __gateBCloudflaredRestartTimer = setTimeout(() => {
            __gateBCloudflaredRestartTimer = null;
            try {
              const p = (typeof tryBootstrapOnce === 'function')
                ? tryBootstrapOnce({
                    forceRefresh: shouldForceRefreshOnExit,
                    reason: shouldForceRefreshOnExit ? (__gateBCredentialRefreshReason || 'cloudflared_credential_invalid') : 'cloudflared_exit'
                  })
                : maybeBootstrapGateBToken();
              p.catch((e) => {
                try { logger.warn('[GATE_B][BOOTSTRAP] auto-restart falhou', { error: (e && e.message) || String(e) }); } catch {}
              });
            } catch {}
          }, waitMs);
          try { __gateBCloudflaredRestartTimer.unref?.(); } catch {}
        } catch {}
      });
      return true;
    } catch {
      return false;
    }
    })();
    try { return await cloudflaredStartInFlight; }
    finally { cloudflaredStartInFlight = null; }
  };

  const sleepMs = (ms) => new Promise((r) => setTimeout(r, Math.max(0, Number(ms) || 0)));
  const pickRetryDelayMs = () => {
    const base = Math.max(60000, Number(process.env.GATE_B_BOOTSTRAP_RETRY_MS || 60000) || 60000);
    const jitter = Math.max(0, Number(process.env.GATE_B_BOOTSTRAP_RETRY_JITTER_MS || 5000) || 5000);
    return base + Math.floor(Math.random() * jitter);
  };

  const resolveBootstrapUrls = () => {
    const u = String(BOOTSTRAP_URL || '').trim().replace(/\/+$/, '');
    if (!u) return [];
    const arr = [];
    if (/\/api\/edge\/bootstrap$/i.test(u)) {
      arr.push(u);
    } else {
      // 1) tenta base (caso proxy faça rewrite)
      arr.push(u);
      // 2) tenta path canônico direto
      arr.push(`${u}/api/edge/bootstrap`);
    }
    return Array.from(new Set(arr.filter(Boolean)));
  };

  const scheduleRetry = () => {
    try {
      if (__gateBRetryTimer) return;
      const waitMs = pickRetryDelayMs();
      __gateBRetryTimer = setTimeout(async () => {
        __gateBRetryTimer = null;
        try { await tryBootstrapOnce(); } catch {}
      }, waitMs);
      try { __gateBRetryTimer.unref?.(); } catch {}
      logger.warn(`⚠️ [GATE_B][RETRY] Falha no provisionamento central. Aguardando ${Math.round(waitMs / 1000)} segundos para re-tentativa automática...`);
    } catch {}
  };

  const tryBootstrapOnce = async (opts = {}) => {
    const requestedForceRefresh = isTruthy(opts && opts.forceRefresh);
    const requestedForceReason = String((opts && opts.reason) || '').trim() || null;
    const forceGate = requestedForceRefresh ? __canAttemptForceRefresh(requestedForceReason || 'force_refresh') : { ok: false };
    const provisioningPending = Number(__gateBProvisioningPendingUntil || 0) > Date.now();
    // Importante: durante janela de provisioning pendente, fazemos "poll" normal (sem force),
    // mas sem reaproveitar token velho localmente.
    const forceRefresh = requestedForceRefresh && !!forceGate.ok;
    const forceReason = requestedForceReason || (requestedForceRefresh ? 'manual_force_refresh' : null);
    if (requestedForceRefresh && !forceRefresh) {
      try {
        logger.info('[GATE_B][BOOTSTRAP] force_refresh_suprimido', { reason: forceReason, blockedBy: forceGate.blockedBy, waitMs: forceGate.waitMs });
      } catch {}
    }
    if (forceRefresh) {
      __markForceRefresh(forceReason);
    }
    if (__gateBInFlight) return false;
    __gateBInFlight = true;
    try {
      const hostIdLocal = (readHostId() || getOrCreateHostId()) || null;
      __gateBUpdateRuntime({
        hostId: hostIdLocal,
        bootstrap: {
          ...( (__gateBRuntime && __gateBRuntime.bootstrap) ? __gateBRuntime.bootstrap : {} ),
          lastUrl: null,
          lastStatus: null,
          lastError: null
        }
      });
      try {
        if (__gateBCloudflaredStarted && __gateBCloudflaredChild && __gateBCloudflaredChild.exitCode != null) {
          __gateBCloudflaredStarted = false;
          __gateBCloudflaredChild = null;
        }
      } catch {}
      const existing = sanitizeBundleForCurrentHost(readBundle(), hostIdLocal);
      try {
        const ex = existing && typeof existing === 'object' ? existing : null;
        __gateBUpdateRuntime({
          bundle: {
            present: !!ex,
            hostFqdn: ex && ex.hostFqdn ? String(ex.hostFqdn) : null,
            hasTunnelToken: !!(ex && ex.tunnelToken),
            hasInfraSecret: !!(ex && ex.infraSecret),
            source: ex && ex.source ? String(ex.source) : null,
            updatedAt: ex && typeof ex.updatedAt === 'number' ? ex.updatedAt : null
          }
        });
      } catch {}
      if (existing && existing.tunnelToken) {
        const shouldReuseExistingToken = !forceRefresh && !provisioningPending;
        if (shouldReuseExistingToken && !__gateBCloudflaredStarted) {
          const ok = await spawnCloudflaredToken(existing.tunnelToken);
          __gateBCloudflaredStarted = !!ok;
          logger.info('[GATE_B][BOOTSTRAP] bundle_presente: cloudflared_token_start=' + (ok ? 'ok' : 'fail'));
        }
        if (shouldReuseExistingToken && ensureCtBaseFromBootstrapUrl()) {
          if (__isGateBCloudflaredChildAlive()) {
            __markGateBCloudflaredStartedFromChild();
            notifyGateBReady();
            return true;
          }
          logger.warn('[GATE_B][BOOTSTRAP] bundle_presente mas cloudflared nao esta vivo; reagendando');
          scheduleRetry();
          return false;
        }
      }

      const tokenEnv = String(process.env.CONVENIENTE_GATE_B_TUNNEL_TOKEN || '').trim();
      if (tokenEnv) {
        writeBundleAtomic({
          hostFqdn: existing && existing.hostFqdn ? existing.hostFqdn : null,
          tunnelToken: tokenEnv,
          infraSecret: (existing && existing.infraSecret) ? existing.infraSecret : null,
          updatedAt: Date.now(),
          source: 'env'
        });
        __gateBUpdateRuntime({
          bundle: {
            present: true,
            hostFqdn: existing && existing.hostFqdn ? String(existing.hostFqdn) : null,
            hasTunnelToken: true,
            hasInfraSecret: !!(existing && existing.infraSecret),
            source: 'env',
            updatedAt: Date.now()
          }
        });
        if (!__gateBCloudflaredStarted) {
          const ok = await spawnCloudflaredToken(tokenEnv);
          __gateBCloudflaredStarted = !!ok;
          logger.info('[GATE_B][BOOTSTRAP] token_env: cloudflared_token_start=' + (ok ? 'ok' : 'fail'));
        }
        if (ensureCtBaseFromBootstrapUrl()) {
          if (__isGateBCloudflaredChildAlive()) {
            __markGateBCloudflaredStartedFromChild();
            notifyGateBReady();
            return true;
          }
          logger.warn('[GATE_B][BOOTSTRAP] token_env mas cloudflared nao esta vivo; reagendando');
          scheduleRetry();
          return false;
        }
      }

      if (typeof fetch !== 'function') {
        logger.warn('[GATE_B][RETRY] fetch_unavailable');
        __gateBUpdateRuntime({
          bootstrap: {
            ...( (__gateBRuntime && __gateBRuntime.bootstrap) ? __gateBRuntime.bootstrap : {} ),
            lastAttemptAt: Date.now(),
            lastError: 'fetch_unavailable'
          }
        });
        scheduleRetry();
        return false;
      }

      const urls = resolveBootstrapUrls();
      if (!urls.length) {
        logger.warn('[GATE_B][RETRY] bootstrap_url_empty');
        __gateBUpdateRuntime({
          bootstrap: {
            ...( (__gateBRuntime && __gateBRuntime.bootstrap) ? __gateBRuntime.bootstrap : {} ),
            lastAttemptAt: Date.now(),
            lastError: 'bootstrap_url_empty'
          }
        });
        scheduleRetry();
        return false;
      }

      const hostId = hostIdLocal;
      const body = {
        hostId,
        hostname: os.hostname(),
        ts: Date.now(),
        want: 'gate_b_token_v1'
      };
      if (forceRefresh) {
        body.forceRefresh = true;
        if (forceReason) body.reason = forceReason;
      }
      const headers = { 'content-type': 'application/json' };
      if (BOOTSTRAP_SECRET) headers['x-bootstrap-secret'] = BOOTSTRAP_SECRET;

      let lastStatus = 0;
      let lastError = '';
      __gateBUpdateRuntime({
        bootstrap: {
          ...( (__gateBRuntime && __gateBRuntime.bootstrap) ? __gateBRuntime.bootstrap : {} ),
          lastAttemptAt: Date.now(),
          lastUrl: urls[0] ? String(urls[0]) : null,
          lastStatus: null,
          lastError: null,
          forceRefresh: !!forceRefresh,
          forceReason,
          provisioningPending
        }
      });

      for (const url of urls) {
        const controller = new AbortController();
        const to = setTimeout(() => controller.abort(), 6500);
        try {
          __gateBUpdateRuntime({
            bootstrap: {
              ...( (__gateBRuntime && __gateBRuntime.bootstrap) ? __gateBRuntime.bootstrap : {} ),
              lastUrl: String(url)
            }
          });
          const res = await fetch(url, { method: 'POST', redirect: 'manual', headers, body: JSON.stringify(body), signal: controller.signal });
          lastStatus = Number(res.status || 0) || 0;
          __gateBUpdateRuntime({
            bootstrap: {
              ...( (__gateBRuntime && __gateBRuntime.bootstrap) ? __gateBRuntime.bootstrap : {} ),
              lastStatus
            }
          });
          const contentType = String(res.headers.get('content-type') || '');
          const location = String(res.headers.get('location') || '');
          if (lastStatus >= 300 && lastStatus < 400) {
            lastError = 'bootstrap_redirect';
            logger.warn('[GATE_B][RETRY] redirect_detectado', { status: lastStatus, url, location });
            continue;
          }
          const raw = await res.text().catch(() => '');
          if (lastStatus === 202) {
            const parsed202 = (() => { try { return raw ? JSON.parse(raw) : null; } catch { return null; } })();
            // Mesmo em provisioning: já grava ctBaseUrl (não espera tunnel).
            try {
              const fromPayload = parsed202 && parsed202.ctBaseUrl ? String(parsed202.ctBaseUrl).trim() : '';
              let fromUrl = '';
              try { const u = new URL(String(url)); fromUrl = `${u.protocol}//${u.host}`; } catch {}
              const inbound = Object.assign({}, parsed202 || {});
              if (!String(inbound.ctBaseUrl || '').trim() && fromUrl) inbound.ctBaseUrl = fromUrl;
              const applied = applyInboundCtConfig(inbound);
              if (!applied.ok) throw new Error(applied.error || 'write_ct_config_failed');
            } catch (eWrite) {
              try { logger.warn('[GATE_B][BOOTSTRAP] ctBaseUrl persist fail (202)', { error: (eWrite && eWrite.message) || String(eWrite) }); } catch {}
            }
            const retryAfterSec = Number(parsed202 && parsed202.retryAfterSec || 0) || 0;
            if (retryAfterSec > 0 && retryAfterSec < 600) {
              // “primeiro mundo”: CT está provisionando; retenta rápido sem esperar 60s
              const ms = Math.max(3000, Math.floor(retryAfterSec * 1000));
              logger.warn('[GATE_B][RETRY] ct_provisioning', { retryAfterSec, url });
              __gateBProvisioningPendingUntil = Date.now() + ms + 2000;
              __gateBUpdateRuntime({
                bootstrap: {
                  ...( (__gateBRuntime && __gateBRuntime.bootstrap) ? __gateBRuntime.bootstrap : {} ),
                  provisioningPending: true,
                  provisioningPendingUntil: __gateBProvisioningPendingUntil
                }
              });
              if (requestedForceRefresh) {
                stopCloudflaredChild();
              }
              try {
                if (__gateBRetryTimer) { clearTimeout(__gateBRetryTimer); __gateBRetryTimer = null; }
                __gateBRetryTimer = setTimeout(async () => {
                  __gateBRetryTimer = null;
                  try { await tryBootstrapOnce({ forceRefresh: false, reason: 'ct_provisioning_poll' }); } catch {}
                }, ms);
                try { __gateBRetryTimer.unref?.(); } catch {}
              } catch {}
              return false;
            }
            lastError = 'ct_provisioning';
            continue;
          }
          if (!res.ok) {
            lastError = `status_${lastStatus}`;
            try { if (raw) logger.warn('[GATE_B][RETRY] corpo_resposta', { status: lastStatus, ct: contentType, raw: String(raw).slice(0, 220), url }); } catch {}
            continue;
          }
          const parsed = (() => { try { return raw ? JSON.parse(raw) : null; } catch { return null; } })();
          if (!parsed || typeof parsed !== 'object') {
            lastError = 'ct_bootstrap_not_json';
            logger.warn('[GATE_B][RETRY] resposta_ok_mas_invalida', { status: lastStatus, ct: contentType, url, raw: String(raw || '').slice(0, 220) });
            continue;
          }
          const tunnelToken = parsed && parsed.tunnelToken ? String(parsed.tunnelToken).trim() : '';
          const hostFqdn = parsed && parsed.hostFqdn ? String(parsed.hostFqdn).trim() : '';
          const infraSecret = parsed && parsed.infraSecret ? String(parsed.infraSecret).trim() : '';
          const previousToken = String((existing && existing.tunnelToken) ? existing.tunnelToken : '').trim();
          // Contrato ninja: ctBaseUrl vem no bootstrap (ou deriva da URL). Sem depender de set_ct_config/log secret.
          try {
            const fromPayload = parsed && parsed.ctBaseUrl ? String(parsed.ctBaseUrl).trim() : '';
            let fromUrl = '';
            try {
              const u = new URL(String(url));
              fromUrl = `${u.protocol}//${u.host}`;
            } catch {}
            const inbound = Object.assign({}, parsed || {});
            if (!String(inbound.ctBaseUrl || '').trim() && fromUrl) inbound.ctBaseUrl = fromUrl;
            const applied = applyInboundCtConfig(inbound);
            if (!applied.ok) throw new Error(applied.error || 'write_ct_config_failed');
            logger.info('[GATE_B][BOOTSTRAP] ct config persistida', {
              hasBase: applied.hasBase === true,
              hasTextVerifiedKey: applied.hasTextVerifiedKey === true,
              hasTextVerifiedUsername: applied.hasTextVerifiedUsername === true,
              complete: applied.complete === true
            });
          } catch (eWrite) {
            try { logger.warn('[GATE_B][BOOTSTRAP] ctBaseUrl persist fail', { error: (eWrite && eWrite.message) || String(eWrite) }); } catch {}
          }

          // Sempre cacheia host/secret quando vier (mesmo sem tunnel token), para reduzir acoplamento.
          if (hostFqdn || infraSecret) {
            writeBundleAtomic({
              hostFqdn: hostFqdn || (existing && existing.hostFqdn) || null,
              tunnelToken: tunnelToken || (existing && existing.tunnelToken) || null,
              infraSecret: infraSecret || (existing && existing.infraSecret) || null,
              updatedAt: Date.now(),
              source: 'ct_bootstrap_partial'
            });
            __gateBUpdateRuntime({
              bundle: {
                present: true,
                hostFqdn: hostFqdn ? String(hostFqdn) : ((existing && existing.hostFqdn) ? String(existing.hostFqdn) : null),
                hasTunnelToken: !!(tunnelToken || (existing && existing.tunnelToken)),
                hasInfraSecret: !!(infraSecret || (existing && existing.infraSecret)),
                source: 'ct_bootstrap_partial',
                updatedAt: Date.now()
              }
            });
          }

          if (!tunnelToken) {
            lastError = 'ct_bootstrap_missing_token';
            continue;
          }
          // Cache local de bundle (autonomia pós-configuração)
          writeBundleAtomic({
            hostFqdn: hostFqdn || null,
            tunnelToken,
            infraSecret: infraSecret || null,
            updatedAt: Date.now(),
            source: 'ct_bootstrap'
          });
          __gateBUpdateRuntime({
            bundle: {
              present: true,
              hostFqdn: hostFqdn ? String(hostFqdn) : null,
              hasTunnelToken: true,
              hasInfraSecret: !!infraSecret,
              source: 'ct_bootstrap',
              updatedAt: Date.now()
            },
            bootstrap: {
              ...( (__gateBRuntime && __gateBRuntime.bootstrap) ? __gateBRuntime.bootstrap : {} ),
              lastOkAt: Date.now(),
              lastStatus,
              forceRefresh: !!forceRefresh,
              forceReason,
              credentialRefreshNeeded: false,
              credentialRefreshReason: null,
              provisioningPending: false,
              provisioningPendingUntil: null
            }
          });
          __gateBProvisioningPendingUntil = 0;
          __gateBCredentialRefreshNeeded = false;
          __gateBCredentialRefreshReason = null;
          const tokenRotated = !!previousToken && previousToken !== tunnelToken;
          if ((__gateBCloudflaredStarted && tokenRotated) || forceRefresh) {
            stopCloudflaredChild();
          }
          if (!__gateBCloudflaredStarted) {
            const ok = await spawnCloudflaredToken(tunnelToken);
            __gateBCloudflaredStarted = !!ok;
            logger.info('[GATE_B][BOOTSTRAP] ct_bootstrap_ok: cloudflared_token_start=' + (ok ? 'ok' : 'fail'), { forceRefresh, tokenRotated });
          } else {
            logger.info('[GATE_B][BOOTSTRAP] ct_bootstrap_ok: bundle atualizado (cloudflared já ativo)', { forceRefresh, tokenRotated });
          }
          if (__isGateBCloudflaredChildAlive()) {
            __markGateBCloudflaredStartedFromChild();
            notifyGateBReady();
            return true;
          }
          logger.warn('[GATE_B][BOOTSTRAP] ct_bootstrap_ok mas cloudflared nao esta vivo; reagendando');
          scheduleRetry();
          return false;
        } finally {
          clearTimeout(to);
        }
      }

      logger.warn(`⚠️ [GATE_B][RETRY] Falha no provisionamento central (Status: ${lastStatus || 'ERR'}). Aguardando 60 segundos para re-tentativa automática...`);
      if (lastError) logger.warn('[GATE_B][RETRY] motivo', { error: lastError });
      __gateBUpdateRuntime({
        bootstrap: {
          ...( (__gateBRuntime && __gateBRuntime.bootstrap) ? __gateBRuntime.bootstrap : {} ),
          lastStatus: lastStatus || null,
          lastError: lastError || null
        }
      });
      scheduleRetry();
      return false;
    } catch (e) {
      const msg = (e && e.message) ? String(e.message) : String(e);
      logger.warn(`⚠️ [GATE_B][RETRY] Falha no provisionamento central (Status: ERR). Aguardando 60 segundos para re-tentativa automática...`);
      logger.warn('[GATE_B][RETRY] excecao', { error: msg });
      __gateBUpdateRuntime({
        bootstrap: {
          ...( (__gateBRuntime && __gateBRuntime.bootstrap) ? __gateBRuntime.bootstrap : {} ),
          lastStatus: null,
          lastError: msg
        }
      });
      scheduleRetry();
      return false;
    } finally {
      __gateBInFlight = false;
    }
  };

  const isEdgeFailureStatus = (status) => {
    const s = Number(status || 0) || 0;
    return [502, 503, 520, 521, 522, 523, 524, 525, 526].includes(s);
  };

  const probePublicEdgeHealth = async () => {
    try {
      if (typeof fetch !== 'function') return;
      const bundle = readBundle();
      const hostFqdn = String((bundle && bundle.hostFqdn) ? bundle.hostFqdn : '').trim();
      if (!hostFqdn) return;
      const base = /^https?:\/\//i.test(hostFqdn) ? hostFqdn.replace(/\/+$/, '') : `https://${hostFqdn}`.replace(/\/+$/, '');
      const probeUrl = `${base}/api/status`;
      const controller = new AbortController();
      const to = setTimeout(() => controller.abort(), 5500);
      let status = 0;
      let errMsg = '';
      try {
        const res = await fetch(probeUrl, { method: 'GET', redirect: 'manual', signal: controller.signal });
        status = Number(res.status || 0) || 0;
      } catch (e) {
        errMsg = (e && e.message) ? String(e.message) : String(e);
      } finally {
        clearTimeout(to);
      }

      const ok = !errMsg && status >= 200 && status < 500 && !isEdgeFailureStatus(status);
      if (ok) {
        __gateBEdgeProbeState = {
          ...__gateBEdgeProbeState,
          consecutiveFailures: 0,
          lastStatus: status || null,
          lastError: null,
          lastOkAt: Date.now(),
          outageSince: null,
          localRecoveryAttempts: 0,
          lastLocalRecoveryAt: null
        };
      } else {
        const nextFails = Number(__gateBEdgeProbeState.consecutiveFailures || 0) + 1;
        const now = Date.now();
        const outageSince = Number(__gateBEdgeProbeState.outageSince || 0) || now;
        __gateBEdgeProbeState = {
          ...__gateBEdgeProbeState,
          consecutiveFailures: nextFails,
          lastStatus: status || null,
          lastError: errMsg || (status ? `status_${status}` : 'edge_probe_failed'),
          outageSince
        };
        const lastForce = Number(__gateBEdgeProbeState.lastForceRefreshAt || 0) || 0;
        const inCooldown = now - lastForce < EDGE_FORCE_REFRESH_COOLDOWN_MS;
        if (nextFails >= EDGE_PROBE_FAIL_THRESHOLD) {
          const lastLocalRecoveryAt = Number(__gateBEdgeProbeState.lastLocalRecoveryAt || 0) || 0;
          const localRecoveryAttempts = Number(__gateBEdgeProbeState.localRecoveryAttempts || 0) || 0;
          const localRecoveryCooldownOk = !lastLocalRecoveryAt || (now - lastLocalRecoveryAt >= EDGE_LOCAL_RECOVERY_COOLDOWN_MS);
          const canAttemptLocalRecovery = localRecoveryCooldownOk && (localRecoveryAttempts < EDGE_LOCAL_RECOVERY_MAX_ATTEMPTS);
          const prolongedOutage = now - outageSince >= EDGE_FORCE_ON_PROLONGED_OUTAGE_MS;

          if (__gateBCredentialRefreshNeeded && !inCooldown) {
            __gateBEdgeProbeState.lastForceRefreshAt = now;
            logger.warn('[GATE_B][EDGE_PROBE] falha persistente + credencial invalida; solicitando reprovisionamento no CT', {
              hostFqdn,
              status: status || null,
              error: errMsg || null,
              consecutiveFailures: nextFails,
              reason: __gateBCredentialRefreshReason
            });
            await tryBootstrapOnce({ forceRefresh: true, reason: __gateBCredentialRefreshReason || `edge_probe_${status || 'err'}` });
          } else if (canAttemptLocalRecovery) {
            __gateBEdgeProbeState.localRecoveryAttempts = localRecoveryAttempts + 1;
            __gateBEdgeProbeState.lastLocalRecoveryAt = now;
            logger.warn('[GATE_B][EDGE_PROBE] falha persistente; tentando autocura local sem CT', {
              hostFqdn,
              consecutiveFailures: nextFails,
              localRecoveryAttempt: __gateBEdgeProbeState.localRecoveryAttempts,
              maxAttempts: EDGE_LOCAL_RECOVERY_MAX_ATTEMPTS
            });
            stopCloudflaredChild();
            await tryBootstrapOnce({ forceRefresh: false, reason: 'edge_probe_local_recover' });
          } else if (!inCooldown && prolongedOutage) {
            __gateBEdgeProbeState.lastForceRefreshAt = now;
            logger.warn('[GATE_B][EDGE_PROBE] indisponibilidade prolongada; escalando para CT', {
              hostFqdn,
              consecutiveFailures: nextFails,
              outageMs: now - outageSince,
              reason: 'edge_probe_prolonged_outage'
            });
            await tryBootstrapOnce({ forceRefresh: true, reason: 'edge_probe_prolonged_outage' });
          }
        }
      }

      __gateBUpdateRuntime({
        edgeProbe: {
          hostFqdn,
          enabled: EDGE_PROBE_ENABLED,
          intervalMs: EDGE_PROBE_INTERVAL_MS,
          failThreshold: EDGE_PROBE_FAIL_THRESHOLD,
          cooldownMs: EDGE_FORCE_REFRESH_COOLDOWN_MS,
          localRecoveryCooldownMs: EDGE_LOCAL_RECOVERY_COOLDOWN_MS,
          localRecoveryMaxAttempts: EDGE_LOCAL_RECOVERY_MAX_ATTEMPTS,
          forceOnProlongedOutageMs: EDGE_FORCE_ON_PROLONGED_OUTAGE_MS,
          forceRefreshMinIntervalMs: FORCE_REFRESH_MIN_INTERVAL_MS,
          forceRefreshBootGraceMs: FORCE_REFRESH_BOOT_GRACE_MS,
          lastForceRefreshAt: __gateBLastForceRefreshAt || null,
          lastForceRefreshReason: __gateBLastForceRefreshReason || null,
          credentialRefreshNeeded: __gateBCredentialRefreshNeeded,
          credentialRefreshReason: __gateBCredentialRefreshReason,
          ...__gateBEdgeProbeState
        }
      });
    } catch {}
  };

  // Primeira tentativa no boot (não bloqueante).
  await tryBootstrapOnce();
  if (EDGE_PROBE_ENABLED) {
    if (!__gateBEdgeProbeTimer) {
      __gateBEdgeProbeTimer = setInterval(() => {
        probePublicEdgeHealth().catch(() => {});
      }, EDGE_PROBE_INTERVAL_MS);
      try { __gateBEdgeProbeTimer.unref?.(); } catch {}
    }
    probePublicEdgeHealth().catch(() => {});
  }
}

// Helpers/pontes
const fileStore = require('./scripts/fileStore.js');

// supervisor interno unificado (importação obrigatória — side effect: inicializa timers ttl/probe)
const supervisor = require('./scripts/supervisor.js');
const networkRotation = require('./scripts/networkRotation.js');
const dailyWindowScheduler = require('./scripts/dailyWindowScheduler.js');
const terminalAccountCleanupScheduler = require('./scripts/terminalAccountCleanupScheduler.js');

// Dashboard monitor
const { applyCommands: applyInfraCommands } = require('./scripts/dashboard.js');
const logPorter = require('./scripts/logPorter.js');
const { readCtConfig, applyInboundCtConfig } = require('./scripts/ctConfig.js');

// Inicialização
const app = express();
const PORT = 8088;

// Inicia backup automático (rollback rápido do conveniente)
startAutoBackupConveniente();

// ===================== CORS restrito =====================
/**
 * CORS Middleware restritivo:
 * - Permite apenas origens localhost:<PORT> e 127.0.0.1:<PORT>
 * - Permite origin indefinido (Electron/localfile).
 * - Bloqueia o resto com erro CORS explícito.
 */
const allowedOrigins = [
  `http://localhost:${PORT}`,
  `http://127.0.0.1:${PORT}`
];
app.use((req, res, next) => {
  const origin = req.headers.origin;
  // Express pode reportar IPv6/IPv4-mapped (ex.: ::ffff:127.0.0.1). Trate como local.
  const ip = String(req.ip || '').toLowerCase();
  const host = String(req.hostname || '').toLowerCase();
  const isLocalIp =
    ip === '127.0.0.1' ||
    ip === '::1' ||
    ip.startsWith('::ffff:127.0.0.1');
  const isLocalHost =
    host === 'localhost' ||
    host === '127.0.0.1';
  const isLocalReq = isLocalIp || isLocalHost;
  // Electron/file:// costuma enviar Origin: null. Trate como “sem origin” se for local.
  const originIsNull = (String(origin || '').trim().toLowerCase() === 'null');
  if (
    allowedOrigins.includes(origin) ||
    ((!origin || originIsNull) && isLocalReq)
  ) {
    // Libera CORS somente para as origens válidas e undefined
    res.header('Access-Control-Allow-Origin', origin || '*');
    res.header('Access-Control-Allow-Methods', 'GET,PUT,POST,DELETE,OPTIONS');
    res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Infra-Secret');
    if (req.method === 'OPTIONS') {
      // Pré-flight para CORS
      return res.sendStatus(204);
    }
    return next();
  } else {
    // Bloqueia tudo que não é de painel local
    res.status(403).json({
      error: 'CORS Restrito: apenas painel local pode acessar este serviço.'
    });
  }
});
// ===================== Fim CORS restrito =====================

// ===================== Body Parsers =====================
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true }));
app.use((err, req, res, next) => {
  const msg = String((err && err.message) || '');
  if (err && (err.type === 'request.aborted' || /request aborted/i.test(msg))) {
    try { if (!res.headersSent) res.status(400).end(); } catch {}
    return;
  }
  return next(err);
});
// ===================== Fim Body Parsers =====================

// ===================== Forensic Logs (Caixa-preta Universal) =====================
// Diretriz: instrumentação imutável, sem alterar lógicas de motor.
const FORENSIC_EDGE_LOG_PATH = path.join(__dirname, 'dados', 'forensic_edge.log');
const LEADS_BRUTOS_JSONL_PATH = path.join(__dirname, 'dados', 'leads_brutos.jsonl');
const MENSAGENS_PENDENTES_JSONL_PATH = path.join(__dirname, 'dados', 'mensagens_pendentes.jsonl');
const MENSAGENS_PENDENTES_CURSOR_PATH = path.join(__dirname, 'dados', 'mensagens_pendentes.cursor.json');

const FORENSIC_EDGE_ROTATE_MAX_BYTES = 10 * 1024 * 1024; // 10MB hard ceiling (RAM constante)
function __rotateForensicFileIfNeededSync(fp) {
  try {
    const p = String(fp || '').trim();
    if (!p) return false;
    if (!fs.existsSync(p)) return false;
    const st = fs.statSync(p);
    const size = Number(st && st.size || 0) || 0;
    if (size < FORENSIC_EDGE_ROTATE_MAX_BYTES) return false;

    const keep = 3;
    for (let i = keep; i >= 1; i--) {
      const src = `${p}.${i}`;
      const dst = `${p}.${i + 1}`;
      try {
        if (!fs.existsSync(src)) continue;
        if (i === keep) { try { fs.unlinkSync(src); } catch {} continue; }
        try { fs.renameSync(src, dst); } catch {}
      } catch {}
    }
    try { fs.renameSync(p, `${p}.1`); } catch {}
    return true;
  } catch {
    return false;
  }
}
function __forensicEmitSync(filePath, obj) {
  try {
    const fp = String(filePath || '').trim();
    if (!fp) return;
    try { __rotateForensicFileIfNeededSync(fp); } catch {}
    require('./scripts/auditAppend.js').appendLine(fp, obj);
  } catch {}
}

function __forensicEdgeEmit({ account_login = null, thread_key = null, flow_stage = '', details = null } = {}) {
  __forensicEmitSync(FORENSIC_EDGE_LOG_PATH, {
    timestamp: Date.now(),
    account_login: account_login == null ? null : String(account_login || '').trim(),
    thread_key: thread_key == null ? null : String(thread_key || '').trim(),
    flow_stage: String(flow_stage || '').trim(),
    details: (details && typeof details === 'object') ? details : details
  });
}

function __forensicLeadsEmit({ account_login = null, thread_key = null, flow_stage = '', details = null } = {}) {
  __forensicEmitSync(LEADS_BRUTOS_JSONL_PATH, {
    timestamp: Date.now(),
    account_login: account_login == null ? null : String(account_login || '').trim(),
    thread_key: thread_key == null ? null : String(thread_key || '').trim(),
    flow_stage: String(flow_stage || '').trim(),
    details: (details && typeof details === 'object') ? details : details
  });
}

function __tailJsonlSync(filePath, { maxLines = 200, maxBytes = 512 * 1024 } = {}) {
  try {
    const fp = String(filePath || '').trim();
    if (!fp) return { ok: true, path: fp, records: [], lines: 0, bytes_read: 0 };
    if (!fs.existsSync(fp)) return { ok: true, path: fp, records: [], lines: 0, bytes_read: 0 };
    const st = fs.statSync(fp);
    const size = Number(st && st.size || 0) || 0;
    if (!size) return { ok: true, path: fp, records: [], lines: 0, bytes_read: 0 };

    const capBytes = Math.max(8 * 1024, Number(maxBytes || 0) || 0);
    const start = Math.max(0, size - capBytes);
    const toRead = Math.max(0, size - start);
    const buf = Buffer.allocUnsafe(toRead);
    let bytesRead = 0;
    let fd = null;
    try {
      fd = fs.openSync(fp, 'r');
      bytesRead = fs.readSync(fd, buf, 0, toRead, start);
    } finally {
      try { if (fd) fs.closeSync(fd); } catch {}
    }
    const raw = buf.slice(0, bytesRead).toString('utf8');
    let lines = raw.split(/\r?\n/);
    // Se começamos no meio do arquivo, a 1ª linha pode estar truncada.
    if (start > 0 && lines.length) lines = lines.slice(1);
    const tail = lines.map((s) => String(s || '').trim()).filter(Boolean).slice(-Math.max(1, Number(maxLines || 200) || 200));
    const records = tail.map((ln) => {
      try { return JSON.parse(ln); } catch { return { raw_line: ln }; }
    });
    return { ok: true, path: fp, records, lines: tail.length, bytes_read: bytesRead };
  } catch (e) {
    return { ok: false, path: String(filePath || ''), error: 'tail_failed', message: (e && e.message) || String(e), records: [], lines: 0, bytes_read: 0 };
  }
}

function __filterForensicRecords(records, { type = '', account = '' } = {}) {
  const t = String(type || '').trim().toLowerCase();
  const a = String(account || '').trim();
  const arr = Array.isArray(records) ? records : [];
  return arr.filter((r) => {
    if (!r || typeof r !== 'object') return false;
    if (a && String(r.account_login || '').trim() !== a) return false;
    if (t === 'discard') return String(r.flow_stage || '').trim() === 'discard_filter_triggered';
    return true;
  });
}

function __filterQueueRecords(records, { account = '' } = {}) {
  const a = String(account || '').trim();
  const arr = Array.isArray(records) ? records : [];
  return arr.filter((r) => {
    if (!r || typeof r !== 'object') return false;
    if (a && String(r.account_login || '').trim() !== a) return false;
    return true;
  });
}

// Endpoint de extração forense (porta 8088)
app.get('/api/infra/forensic-logs', (req, res) => {
  try {
    const type = String(req && req.query && req.query.type || '').trim();
    const account = String(req && req.query && req.query.account || '').trim();
    const edge = __tailJsonlSync(FORENSIC_EDGE_LOG_PATH, { maxLines: 200 });
    const leads = __tailJsonlSync(LEADS_BRUTOS_JSONL_PATH, { maxLines: 200 });
    const pendentes = __tailJsonlSync(MENSAGENS_PENDENTES_JSONL_PATH, { maxLines: 100, maxBytes: 512 * 1024 });
    const cursorJson = __readJsonFileSafe(MENSAGENS_PENDENTES_CURSOR_PATH);
    const edgeFiltered = __filterForensicRecords(edge.records, { type, account });
    const leadsFiltered = __filterForensicRecords(leads.records, { type, account });
    const pendentesFiltered = __filterQueueRecords(pendentes.records, { account });
    return res.status(200).json({
      ok: true,
      now: Date.now(),
      query: { type: type || null, account: account || null },
      files: {
        forensic_edge: {
          path: edge.path,
          lines: edge.lines,
          bytes_read: edge.bytes_read,
          records: edgeFiltered
        },
        leads_brutos: {
          path: leads.path,
          lines: leads.lines,
          bytes_read: leads.bytes_read,
          records: leadsFiltered
        },
        mensagens_pendentes: {
          path: pendentes.path,
          lines: pendentes.lines,
          bytes_read: pendentes.bytes_read,
          records: pendentesFiltered
        },
        mensagens_pendentes_cursor: {
          path: MENSAGENS_PENDENTES_CURSOR_PATH,
          ok: cursorJson != null,
          json: cursorJson
        }
      }
    });
  } catch (e) {
    return res.status(500).json({ ok: false, error: 'forensic_logs_failed', message: (e && e.message) || String(e) });
  }
});

// Fase 6: Olhos de Deus — relatório agregado (audit + locks + governor + veredito).
// Preferir puxar via CT: POST /api/forensic/olhos-deus_secret { hostId }.
app.get('/api/infra/forensic/olhos-deus', (req, res) => {
  try {
    const windowMin = Math.max(5, Math.min(24 * 60, Number(req.query && req.query.windowMin || 60) || 60));
    const nome = String(req.query && (req.query.nome || req.query.account) || '').trim();
    const diag = require('./scripts/diag_olhos_deus.js');
    const report = diag.buildOlhosDeusReport({ windowMin, nome, writeTxt: true });
    return res.status(200).json(report);
  } catch (e) {
    return res.status(500).json({
      ok: false,
      error: 'olhos_deus_failed',
      message: (e && e.message) || String(e)
    });
  }
});
// ===================== Fim Forensic Logs =====================

// ===================== Infra Auth (Gate B) =====================
function __readJsonFileSafe(p) {
  try {
    if (!fs.existsSync(p)) return null;
    const raw = String(fs.readFileSync(p, 'utf8') || '').trim();
    if (!raw) return null;
    const j = JSON.parse(raw);
    return (j && typeof j === 'object') ? j : null;
  } catch {
    return null;
  }
}

function __resolveInfraSecret() {
  const env = String(process.env.VIRTUS_DELTA_INFRA_SECRET || process.env.INFRA_SECRET || '').trim();
  if (env) return env;
  try {
    const bundlePath = path.join(__dirname, 'dados', 'gate_b_bundle.json');
    const b = __readJsonFileSafe(bundlePath);
    const fromBundle =
      (b && (b.infraSecret || b.infra_secret || b.infraSECRET)) ? String(b.infraSecret || b.infra_secret || b.infraSECRET).trim() : '';
    if (fromBundle) return fromBundle;
  } catch {}
  return '';
}

function __infraAuth(req, res, next) {
  const expected = __resolveInfraSecret();
  if (!expected) return res.status(500).json({ ok: false, error: 'infra_secret_not_configured' });
  const got = String(req.headers['x-infra-secret'] || '').trim();
  if (!got || got !== expected) return res.status(401).json({ ok: false, error: 'unauthorized' });
  return next();
}

// Libertação de malha interna: /api/infra/* sem bloqueio por x-infra-secret.
// Mantemos __infraAuth disponível para eventual rollback controlado.

// ===================== Delta Reply Outbox (Edge) =====================
// Objetivo: aceitar delta_reply em <100ms e NÃO perder comandos
// mesmo se cluster/worker estiver offline (fila durável em disco).
const EDGE_DELTA_REPLY_OUTBOX_DIR = path.join(__dirname, 'dados', 'edge_delta_reply');
const EDGE_DELTA_REPLY_OUTBOX_PATH = path.join(EDGE_DELTA_REPLY_OUTBOX_DIR, 'outbox.jsonl');
const EDGE_DELTA_REPLY_OUTBOX_CURSOR_PATH = path.join(EDGE_DELTA_REPLY_OUTBOX_DIR, 'cursor.json');
const EDGE_DELTA_REPLY_OUTBOX_ACK_DIR = path.join(EDGE_DELTA_REPLY_OUTBOX_DIR, 'acked');
const EDGE_DELTA_RESPONDED_FILENAME = 'chats_respondidos_delta.json';
const EDGE_DELTA_REJECT_STATUS = 'rejected_by_agent';

// ===================== Stock Provision Outbox (Edge) =====================
// Contrato CT: aceitar o pacote da conta imediatamente (HTTP ok) e cadastrar
// em background. Configure/login NÃO bloqueia o ACK de recebimento.
const STOCK_PROVISION_OUTBOX_DIR = path.join(__dirname, 'dados', 'stock_provision_outbox');
const STOCK_PROVISION_PENDING_DIR = path.join(STOCK_PROVISION_OUTBOX_DIR, 'pending');
const STOCK_PROVISION_DONE_DIR = path.join(STOCK_PROVISION_OUTBOX_DIR, 'done');
let __stockProvisionPumpInFlight = false;
const STOCK_PROVISION_FINISHED_PATH = path.join(STOCK_PROVISION_OUTBOX_DIR, 'last_finished.json');
let __stockProvisionFinished = [];

function __edgeStockFinishShouldReturn(error) {
  const m = String(error || '').toLowerCase();
  if (!m) return false;
  return (
    m.includes('cookies inv') ||
    m.includes('c_user') ||
    m.includes('servidor_sem_cidades') ||
    m.includes('cidade_sem_coordenadas') ||
    m.includes('capacity_limit') ||
    m.includes('capacity_sync_failed') ||
    m.includes('missing_city') ||
    m.includes('create_profile_missing_name') ||
    m.includes('perfis_write_failed') ||
    m.includes('manifest_write_failed') ||
    m.includes('provision_lock_busy')
  );
}

function __edgeLoadStockProvisionFinishedSync() {
  if (__stockProvisionFinished.length) return __stockProvisionFinished;
  try {
    if (!fs.existsSync(STOCK_PROVISION_FINISHED_PATH)) return __stockProvisionFinished;
    const arr = JSON.parse(String(fs.readFileSync(STOCK_PROVISION_FINISHED_PATH, 'utf8') || '[]'));
    if (Array.isArray(arr)) __stockProvisionFinished = arr.slice(-20);
  } catch {}
  return __stockProvisionFinished;
}

function __edgeRememberStockProvisionFinished(items) {
  const now = Date.now();
  const list = __edgeLoadStockProvisionFinishedSync();
  for (const it of (Array.isArray(items) ? items : [])) {
    const sid = Number(it && it.stockAccountId || 0) || 0;
    if (!sid) continue;
    const profileName = String(it && it.profileName || '').trim();
    const real = !!(profileName && !profileName.startsWith('__ct_pending__'));
    const error = it && it.ok === true && real ? null : String(it && it.error || (real ? 'provision_configuration_failed' : 'provision_finished_no_profile')).slice(0, 180);
    list.push({
      stockAccountId: sid,
      ok: !!(it && it.ok === true && real),
      profileName: real ? profileName.slice(0, 120) : null,
      city: real && it && it.city ? String(it.city).slice(0, 80) : null,
      error,
      returnToStock: !real && __edgeStockFinishShouldReturn(error),
      finishedAt: now
    });
  }
  while (list.length > 20) list.shift();
  __stockProvisionFinished = list;
  try {
    __edgeEnsureStockProvisionOutboxDirsSync();
    const tmp = STOCK_PROVISION_FINISHED_PATH + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(list), 'utf8');
    fs.renameSync(tmp, STOCK_PROVISION_FINISHED_PATH);
  } catch {}
}

function __edgeNoteStockProvisionFinished(rec, out) {
  const results = (out && Array.isArray(out.results)) ? out.results : [];
  const row = results.find((r) => r && String(r.type || '') === 'stock_provision') || null;
  const det = row && row.details && typeof row.details === 'object' ? row.details : null;
  const actions = det && Array.isArray(det.results) ? det.results : [];
  const noted = [];
  if (actions.length) {
    for (const a of actions) {
      const sid = Number(a && a.stockAccountId || 0) || 0;
      if (!sid) continue;
      noted.push({
        stockAccountId: sid,
        ok: !!(a && a.ok === true),
        profileName: a && a.profileName ? String(a.profileName) : '',
        city: a && a.city ? String(a.city) : '',
        error: a && a.error ? String(a.error) : (row && row.error ? String(row.error) : '')
      });
    }
  } else {
    const ids = Array.isArray(rec && rec.stockAccountIds) ? rec.stockAccountIds : [];
    const err = String((row && row.error) || 'provision_finished_no_profile');
    for (const raw of ids) {
      const sid = Number(raw || 0) || 0;
      if (!sid) continue;
      noted.push({ stockAccountId: sid, ok: false, profileName: '', city: '', error: err });
    }
  }
  if (noted.length) __edgeRememberStockProvisionFinished(noted);
}

function __edgeEnsureStockProvisionOutboxDirsSync() {
  try { fs.mkdirSync(STOCK_PROVISION_PENDING_DIR, { recursive: true }); } catch {}
  try { fs.mkdirSync(STOCK_PROVISION_DONE_DIR, { recursive: true }); } catch {}
}

function __edgeExtractStockProvisionAccountIds(payload) {
  const actions = Array.isArray(payload && payload.actions) ? payload.actions : [];
  const ids = [];
  const seen = new Set();
  for (const a of actions) {
    const id = Number(a && (a.stockAccountId || a.stock_account_id) || 0) || 0;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

function __edgeListStockProvisionOutboxSync() {
  __edgeEnsureStockProvisionOutboxDirsSync();
  const accountIds = [];
  const seen = new Set();
  let pendingCount = 0;
  let oldestEnqueuedAt = 0;
  try {
    const files = fs.readdirSync(STOCK_PROVISION_PENDING_DIR)
      .filter((f) => String(f || '').toLowerCase().endsWith('.json'));
    pendingCount = files.length;
    for (const fileName of files) {
      let rec = null;
      try {
        rec = JSON.parse(String(fs.readFileSync(path.join(STOCK_PROVISION_PENDING_DIR, fileName), 'utf8') || '{}'));
      } catch {
        continue;
      }
      const enq = Number(rec && rec.enqueuedAt || 0) || 0;
      if (enq && (!oldestEnqueuedAt || enq < oldestEnqueuedAt)) oldestEnqueuedAt = enq;
      const ids = Array.isArray(rec && rec.stockAccountIds)
        ? rec.stockAccountIds
        : __edgeExtractStockProvisionAccountIds(rec && rec.payload);
      for (const oid of ids) {
        const n = Number(oid || 0) || 0;
        if (!n || seen.has(n)) continue;
        seen.add(n);
        accountIds.push(n);
      }
    }
  } catch {}
  const finished = __edgeLoadStockProvisionFinishedSync();
  return {
    pendingCount,
    pendingAccountIds: accountIds,
    pumpInFlight: !!__stockProvisionPumpInFlight,
    oldestEnqueuedAt: oldestEnqueuedAt || null,
    oldestAgeMs: oldestEnqueuedAt ? Math.max(0, Date.now() - oldestEnqueuedAt) : 0,
    lastFinished: finished.slice(-8)
  };
}

function __edgeAcceptStockProvisionToDiskSync(cmd) {
  __edgeEnsureStockProvisionOutboxDirsSync();
  const cmdId = String(cmd && cmd.id || '').trim()
    || (crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString('hex'));
  const payload = (cmd && cmd.payload && typeof cmd.payload === 'object')
    ? cmd.payload
    : ((cmd && cmd.data && typeof cmd.data === 'object') ? cmd.data : null);
  if (!payload || typeof payload !== 'object') {
    return { ok: false, error: 'missing_payload', cmdId };
  }
  const stockAccountIds = __edgeExtractStockProvisionAccountIds(payload);
  if (!stockAccountIds.length) {
    return { ok: false, error: 'missing_stockAccountId', cmdId };
  }
  const pendingPath = path.join(STOCK_PROVISION_PENDING_DIR, `${cmdId}.json`);
  const donePath = path.join(STOCK_PROVISION_DONE_DIR, `${cmdId}.json`);
  if (fs.existsSync(donePath) || fs.existsSync(pendingPath)) {
    return {
      ok: true,
      cmdId,
      duplicate: true,
      stockAccountIds,
      batchId: String(payload.batchId || '').trim() || null
    };
  }

  // Blindagem local: a mesma stockAccountId não pode entrar 2x na fila pendente.
  try {
    const want = new Set(stockAccountIds.map((n) => Number(n) || 0).filter(Boolean));
    const files = fs.readdirSync(STOCK_PROVISION_PENDING_DIR)
      .filter((f) => String(f || '').toLowerCase().endsWith('.json'));
    for (const fileName of files) {
      if (String(fileName) === `${cmdId}.json`) continue;
      let other = null;
      try {
        other = JSON.parse(String(fs.readFileSync(path.join(STOCK_PROVISION_PENDING_DIR, fileName), 'utf8') || '{}'));
      } catch { continue; }
      const otherIds = Array.isArray(other && other.stockAccountIds)
        ? other.stockAccountIds
        : __edgeExtractStockProvisionAccountIds(other && other.payload);
      for (const oid of otherIds) {
        const n = Number(oid || 0) || 0;
        if (n && want.has(n)) {
          // Já está na fila deste Robe: o CT deve tratar como dono (não devolver ao estoque).
          return {
            ok: true,
            alreadyInflight: true,
            deliveryAccepted: true,
            error: 'stock_account_already_inflight',
            cmdId,
            stockAccountId: n,
            stockAccountIds: [n],
            otherCmdId: String(other && other.id || fileName.replace(/\.json$/i, '')) || null,
            batchId: String(payload.batchId || '').trim() || null
          };
        }
      }
    }
  } catch {}

  const rec = {
    id: cmdId,
    type: 'stock_provision',
    payload,
    enqueuedAt: Date.now(),
    stockAccountIds
  };
  try {
    // create exclusive: falha se outro processo ganhou a corrida do mesmo cmdId
    fs.writeFileSync(pendingPath, JSON.stringify(rec), { encoding: 'utf8', flag: 'wx' });
  } catch (e) {
    if (e && (e.code === 'EEXIST' || /EEXIST/i.test(String(e.message || '')))) {
      return {
        ok: true,
        cmdId,
        duplicate: true,
        stockAccountIds,
        batchId: String(payload.batchId || '').trim() || null
      };
    }
    return {
      ok: false,
      error: (e && e.message) ? String(e.message) : 'stock_provision_persist_failed',
      cmdId
    };
  }
  return {
    ok: true,
    cmdId,
    duplicate: false,
    stockAccountIds,
    batchId: String(payload.batchId || '').trim() || null
  };
}

async function __edgePumpStockProvisionOutbox() {
  if (__stockProvisionPumpInFlight) return;
  __stockProvisionPumpInFlight = true;
  try {
    __edgeEnsureStockProvisionOutboxDirsSync();
    let files = [];
    try {
      files = fs.readdirSync(STOCK_PROVISION_PENDING_DIR)
        .filter((f) => String(f || '').toLowerCase().endsWith('.json'))
        .sort();
    } catch { files = []; }
    for (const fileName of files) {
      const pendingPath = path.join(STOCK_PROVISION_PENDING_DIR, fileName);
      const donePath = path.join(STOCK_PROVISION_DONE_DIR, fileName);
      let rec = null;
      try {
        rec = JSON.parse(String(fs.readFileSync(pendingPath, 'utf8') || '{}'));
      } catch {
        try { fs.renameSync(pendingPath, donePath); } catch {}
        continue;
      }
      const cmd = {
        id: String(rec && rec.id || fileName.replace(/\.json$/i, '')),
        type: 'stock_provision',
        payload: (rec && rec.payload && typeof rec.payload === 'object') ? rec.payload : {}
      };
      if (Number(rec.nextAttemptAt || 0) > Date.now()) continue;
      let provisionOut = null;
      try {
        // Só tira da fila quando o cadastro devolve. Timeout artificial aqui
        // movia o JSON pra done com o Chrome ainda nascendo e o CT reenviava.
        provisionOut = await applyInfraCommands([cmd]);
      } catch (e) {
        provisionOut = {
          ok: false,
          results: [{
            type: 'stock_provision',
            ok: false,
            error: (e && e.message) ? String(e.message) : String(e),
            details: null
          }]
        };
        try {
          forensicLog('STOCK_PROVISION', 'outbox_exec_failed', {
            cmdId: cmd.id,
            error: (e && e.message) ? String(e.message) : String(e)
          });
        } catch {}
      }
      const retry = require('./scripts/stockProvisionRetry').retryPlan(rec, provisionOut);
      if (retry) {
        const tmp = pendingPath + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify(retry), 'utf8');
        fs.renameSync(tmp, pendingPath);
        continue;
      }
      try { __edgeNoteStockProvisionFinished(rec, provisionOut); } catch {}
      try {
        if (fs.existsSync(donePath)) {
          try { fs.unlinkSync(pendingPath); } catch {}
        } else {
          fs.renameSync(pendingPath, donePath);
        }
      } catch {
        try { fs.writeFileSync(donePath, JSON.stringify(rec || {}), 'utf8'); } catch {}
        try { fs.unlinkSync(pendingPath); } catch {}
      }
    }
  } finally {
    __stockProvisionPumpInFlight = false;
    try {
      const left = fs.readdirSync(STOCK_PROVISION_PENDING_DIR)
        .filter((f) => String(f || '').toLowerCase().endsWith('.json'));
      if (left.length) {
        let delay = 300000;
        for (const name of left) {
          try { const next = JSON.parse(fs.readFileSync(path.join(STOCK_PROVISION_PENDING_DIR, name), 'utf8')); delay = Math.min(delay, Math.max(1500, Number(next.nextAttemptAt || 0) - Date.now())); } catch { delay = 1500; }
        }
        setTimeout(() => { __edgeKickStockProvisionPump(); }, delay).unref?.();
      }
    } catch {}
  }
}

function __edgeKickStockProvisionPump() {
  try {
    setImmediate(() => { __edgePumpStockProvisionOutbox().catch(() => {}); });
  } catch {
    try { __edgePumpStockProvisionOutbox().catch(() => {}); } catch {}
  }
}

function __edgeResolveProfileDirSafe(nome) {
  const n = String(nome || '').trim();
  if (!n) return '';
  const base = path.resolve(path.join(__dirname, 'dados', 'perfis'));
  const target = path.resolve(path.join(base, n));
  const basePrefix = base.endsWith(path.sep) ? base : `${base}${path.sep}`;
  if (!target.startsWith(basePrefix)) return '';
  return target;
}

function __edgeReadJsonSafeSync(filePath, fallback = {}) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return fallback;
    const raw = String(fs.readFileSync(filePath, 'utf8') || '').trim();
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return fallback;
    return parsed;
  } catch {
    return fallback;
  }
}

function __edgeWriteJsonAtomicSync(filePath, payload) {
  try {
    if (!filePath) return false;
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tmp, filePath);
    return true;
  } catch {
    return false;
  }
}

function __edgeMarkDeltaRejectedThreadSync({ nome, thread_key, status = EDGE_DELTA_REJECT_STATUS, ts } = {}) {
  const n = String(nome || '').trim();
  const tk = String(thread_key || '').trim();
  const now = Math.max(0, Number(ts || Date.now()) || Date.now());
  if (!n || !tk) return { ok: false, error: 'missing_nome_or_thread_key' };
  const profileDir = __edgeResolveProfileDirSafe(n);
  if (!profileDir) return { ok: false, error: 'invalid_profile_dir' };
  const filePath = path.join(profileDir, EDGE_DELTA_RESPONDED_FILENAME);
  const current = __edgeReadJsonSafeSync(filePath, {});
  const base = (current && typeof current === 'object' && !Array.isArray(current)) ? current : {};
  const currentThreads = (base.rejected_threads && typeof base.rejected_threads === 'object' && !Array.isArray(base.rejected_threads))
    ? base.rejected_threads
    : {};
  const prevThread = (currentThreads[tk] && typeof currentThreads[tk] === 'object' && !Array.isArray(currentThreads[tk]))
    ? currentThreads[tk]
    : {};
  const next = {
    ...base,
    version: Math.max(1, Number(base.version || 1) || 1),
    account_login: String(base.account_login || n).trim() || n,
    initialized_at_ms: Math.max(0, Number(base.initialized_at_ms || base.initializedAt || now) || now),
    created_at_ms: Math.max(0, Number(base.created_at_ms || base.createdAt || now) || now),
    updated_at_ms: now,
    bootstrap_mode: String(base.bootstrap_mode || base.bootstrapMode || 'existing_history').trim() || 'existing_history',
    rejected_threads: {
      ...currentThreads,
      [tk]: {
        status: String(status || EDGE_DELTA_REJECT_STATUS).trim() || EDGE_DELTA_REJECT_STATUS,
        rejected_at_ms: Math.max(0, Number(prevThread.rejected_at_ms || prevThread.ts || now) || now),
        updated_at_ms: now
      }
    }
  };
  const wrote = __edgeWriteJsonAtomicSync(filePath, next);
  if (!wrote) return { ok: false, error: 'persist_failed', filePath };
  return { ok: true, filePath, updated_at_ms: now, nome: n, thread_key: tk };
}

function __edgeEnsureDeltaReplyOutboxDirsSync() {
  try { fs.mkdirSync(EDGE_DELTA_REPLY_OUTBOX_DIR, { recursive: true }); } catch {}
  try { fs.mkdirSync(EDGE_DELTA_REPLY_OUTBOX_ACK_DIR, { recursive: true }); } catch {}
}

let __edgePendingProjectionWarnAt = 0;
function __edgeTrackVirtusReplyPending(rec) {
  try { require('./scripts/virtusReplyPending').mark(rec); }
  catch {
    // Optional navigation may fail closed; response delivery must still proceed.
    if (Date.now() - __edgePendingProjectionWarnAt >= 60000) {
      __edgePendingProjectionWarnAt = Date.now();
      try { logger.warn('[VIRTUS_PENDING] scheduling projection unavailable'); } catch {}
    }
  }
}

function __edgeReadDeltaReplyCursorSync() {
  try {
    if (!fs.existsSync(EDGE_DELTA_REPLY_OUTBOX_CURSOR_PATH)) return { offset: 0 };
    const raw = String(fs.readFileSync(EDGE_DELTA_REPLY_OUTBOX_CURSOR_PATH, 'utf8') || '').trim();
    if (!raw) return { offset: 0 };
    const j = JSON.parse(raw);
    const off = Math.max(0, Number(j && j.offset || 0) || 0);
    return { offset: off };
  } catch {
    return { offset: 0 };
  }
}

function __edgeWriteDeltaReplyCursorSync(offset) {
  try {
    __edgeEnsureDeltaReplyOutboxDirsSync();
    const tmp = EDGE_DELTA_REPLY_OUTBOX_CURSOR_PATH + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ offset: Math.max(0, Number(offset || 0) || 0) }), 'utf8');
    try {
      const fd = fs.openSync(tmp, 'r');
      try { fs.fsyncSync(fd); } catch {}
      try { fs.closeSync(fd); } catch {}
    } catch {}
    fs.renameSync(tmp, EDGE_DELTA_REPLY_OUTBOX_CURSOR_PATH);
    return true;
  } catch {
    return false;
  }
}

function __edgeAckFilePathForCmdId(cmdId) {
  const safe = String(cmdId || '').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 180) || 'cmd';
  return path.join(EDGE_DELTA_REPLY_OUTBOX_ACK_DIR, `ack_${safe}.json`);
}

function __edgeForgetInfraDeadLetterAckSync(cmdId) {
  const cid = String(cmdId || '').trim();
  if (!cid) return false;
  try {
    const fp = __edgeAckFilePathForCmdId(cid);
    if (!(fp && fs.existsSync(fp))) return false;
    const raw = JSON.parse(String(fs.readFileSync(fp, 'utf8') || '{}'));
    if (!(raw && raw.dead_letter === true)) return false;
    if (!__edgeIsInfraWaitDeltaSendError(raw.error) && !__edgeIsInfraWaitDeltaSendError(raw.dead_reason)) {
      return false;
    }
    fs.unlinkSync(fp);
    return true;
  } catch {
    return false;
  }
}

function __edgeHasAckSync(cmdId) {
  try {
    const fp = __edgeAckFilePathForCmdId(cmdId);
    if (!(fp && fs.existsSync(fp))) return false;
    // Contrato de aço: arquivo ack antigo/"ok" genérico NÃO conta.
    // Só pula se houve send final real ou dead-letter explícito.
    try {
      const raw = JSON.parse(String(fs.readFileSync(fp, 'utf8') || '{}'));
      if (raw && raw.dead_letter === true) return true;
      const st = String(
        (raw && raw.final_status)
        || (raw && raw.worker && raw.worker.status)
        || ''
      ).trim().toLowerCase();
      return (
        st === 'send_ok' ||
        st === 'duplicate_done_skip' ||
        st === 'facebook_sent' ||
        st === 'sent_to_facebook'
      );
    } catch {
      return false;
    }
  } catch {
    return false;
  }
}

function __edgeWriteAckSync(cmdId, patch = null) {
  try {
    __edgeEnsureDeltaReplyOutboxDirsSync();
    const fp = __edgeAckFilePathForCmdId(cmdId);
    if (!fp) return false;
    const payload = {
      ok: true,
      cmd_id: String(cmdId || '').trim() || null,
      acked_at: Date.now(),
      ...(patch && typeof patch === 'object' ? patch : {})
    };
    const tmp = fp + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(payload), 'utf8');
    fs.renameSync(tmp, fp);
    if (payload.dead_letter === true || payload.status === 'canceled_final_collect' ||
        __edgeIsDeltaReplyFinalSendStatus(payload.final_status || payload.worker?.status)) {
      try { require('./scripts/virtusReplyPending').settle(cmdId); }
      catch { try { logger.warn('[VIRTUS_PENDING] terminal scheduling update failed'); } catch {} }
    }
    return true;
  } catch {
    return false;
  }
}

function __edgeHasProfileInPerfisSync(nome) {
  const target = String(nome || '').trim();
  if (!target) return false;
  try {
    const perfis = fileStore && typeof fileStore.loadPerfisJson === 'function'
      ? (fileStore.loadPerfisJson() || [])
      : [];
    return perfis.some((p) => String(p && p.nome || '').trim() === target);
  } catch {
    return false;
  }
}

/** Falha de rota/hidratação: sempre requeue no outbox (nunca dead-letter imediato). */
function __edgeIsRoutingDeltaSendError(error) {
  const e = String(error || '').trim().toLowerCase();
  if (!e) return false;
  // Chat excluído / "conteúdo não disponível": dead-letter, sem requeue.
  if (e.includes('thread_content_unavailable')) return false;
  return (
    e.includes('routing_recovery_exhausted') ||
    e.includes('wrong_thread_guard_blocked') ||
    e.includes('messages_boot_not_stable') ||
    e.includes('thread_open_hydration_timeout') ||
    e.includes('thread_open_goto_failed') ||
    e.includes('thread_card_not_found') ||
    e.includes('thread_open_failed') ||
    e.includes('url_mismatch_preventing_cross_routing') ||
    // Gate E2EE / Continuar (chat pessoal): composer não aparece — rotaciona fila, não dead-letter.
    e.includes('composer_missing') ||
    e.includes('thread_login_redirect') ||
    e.includes('thread_e2ee_gate') ||
    e.includes('candidates_exhausted')
  );
}

/**
 * Cool-off após falha de rota: joga pro fim e só tenta de novo depois.
 * Assim um chat pessoal errado NÃO monopoliza a conta enquanto há fila.
 */
const __EDGE_ROUTING_ROTATE_COOL_MS = Math.max(
  15_000,
  Math.min(
    180_000,
    Number(process.env.EDGE_ROUTING_ROTATE_COOL_MS || 45_000) || 45_000
  )
);

/** Conta/servidor/mãos ainda não prontos. A mensagem espera. Não vira erro final. */
function __edgeIsInfraWaitDeltaSendError(error) {
  const e = String(error || '').trim().toLowerCase();
  if (!e) return false;
  if (e.includes('thread_content_unavailable')) return false;
  if (e.includes('composer_text_not_registered')) return false;
  if (e.includes('send_not_confirmed')) return false;
  if (e.includes('id_virtus')) return false;
  if (e.includes('profile_not_found') || e.includes('profile_not_assigned')) return false;
  return (
    e.includes('delta_hands_unavailable') ||
    e.includes('browser_not_connected') ||
    e.includes('host_boot_not_ready') ||
    e.includes('delta_runtime_not_ready') ||
    e.includes('profile_runtime_not_ready') ||
    e.includes('cluster_unavailable') ||
    e.includes('browser_offline') ||
    e.includes('browser has disconnected') ||
    e.includes('target closed') ||
    e.includes('session closed')
  );
}

function __edgeIsNonRetryableDeltaSendError(error) {
  const e = String(error || '').trim().toLowerCase();
  if (e.includes('thread_content_unavailable')) return true;
  // Rota nunca é definitiva — hands/outbox ainda podem recuperar.
  if (__edgeIsRoutingDeltaSendError(e)) return false;
  return (
    e === 'send_not_confirmed_after_enter_only' ||
    e === 'send_not_confirmed_composer_not_empty' ||
    e === 'composer_text_not_registered' ||
    e === 'send_failed_nonretryable'
  );
}

/** Soft-status: navegador/conta offline — CT NÃO deve marcar error_failed_to_send. */
const __EDGE_DEFERRED_OFFLINE_CT_URLS = Object.freeze([
  'https://convenientetecnologia.com/api/attendance/reverse-delivery-status',
  'https://atendimentos.convenientetecnologia.com/api/attendance/reverse-delivery-status'
]);
/** cmdId → { lastAttemptAt, acked } — evita spam; re-tenta se POST falhar. */
const __edgeDeferredOfflineCtByCmd = new Map();
/** Entre tentativas enquanto CT ainda não ACK soft. */
const __EDGE_DEFERRED_OFFLINE_RETRY_MS = 60_000;
/** Mesmo após ACK: reafirma soft no CT (anti buraco se status voltar a received_by_edge). */
const __EDGE_DEFERRED_OFFLINE_REFRESH_MS = 5 * 60_000;
/** Log “conta offline” no máximo 1x por cmd neste intervalo (anti paranoia). */
const __EDGE_OFFLINE_LOG_THROTTLE_MS = 60_000;
const __edgeOfflineLogAtByCmd = new Map();
const __EDGE_OFFLINE_LOG_THROTTLE_TTL_MS = Math.max(
  __EDGE_OFFLINE_LOG_THROTTLE_MS,
  Math.min(6 * 60 * 60 * 1000, Number(process.env.EDGE_OFFLINE_LOG_THROTTLE_TTL_MS || (15 * 60 * 1000)) || (15 * 60 * 1000))
);
const __EDGE_OFFLINE_LOG_THROTTLE_MAX = Math.max(
  256,
  Math.min(20_000, Number(process.env.EDGE_OFFLINE_LOG_THROTTLE_MAX || 4096) || 4096)
);
/** Quantos offline distintos refileirar por scan antes de pausar (backoff). */
const __EDGE_OFFLINE_DEFER_PER_SCAN_CAP = Math.max(
  4,
  Math.min(64, Number(process.env.EDGE_OFFLINE_DEFER_PER_SCAN_CAP || 16) || 16)
);

function __edgeClearDeferredOfflineCtThrottle(cmdId) {
  const cid = String(cmdId || '').trim();
  if (!cid) return;
  try { __edgeDeferredOfflineCtByCmd.delete(cid); } catch {}
}

function __edgeClearOfflineLogThrottle(cmdId) {
  const cid = String(cmdId || '').trim();
  if (!cid) return;
  try { __edgeOfflineLogAtByCmd.delete(cid); } catch {}
}

function __edgePruneOfflineLogThrottle(nowMs = Date.now()) {
  try {
    const now = Math.max(0, Number(nowMs || 0) || Date.now());
    for (const [cid, ts] of __edgeOfflineLogAtByCmd.entries()) {
      const at = Number(ts || 0) || 0;
      if (!cid || !at || (now - at) >= __EDGE_OFFLINE_LOG_THROTTLE_TTL_MS) {
        __edgeOfflineLogAtByCmd.delete(cid);
      }
    }
    while (__edgeOfflineLogAtByCmd.size > __EDGE_OFFLINE_LOG_THROTTLE_MAX) {
      const oldest = __edgeOfflineLogAtByCmd.keys().next().value;
      if (oldest == null) break;
      __edgeOfflineLogAtByCmd.delete(oldest);
    }
  } catch {}
}

function __edgeKickCtDeferredBrowserOffline({ rec, error } = {}) {
  try {
    const cid = String(rec && (rec.client_message_id || rec.id) || '').trim();
    if (!cid) return;
    const now = Date.now();
    const prev = __edgeDeferredOfflineCtByCmd.get(cid) || null;
    const lastAt = Number(prev && prev.lastAttemptAt || 0) || 0;
    const minGap = (prev && prev.acked === true)
      ? __EDGE_DEFERRED_OFFLINE_REFRESH_MS
      : __EDGE_DEFERRED_OFFLINE_RETRY_MS;
    if (lastAt > 0 && (now - lastAt) < minGap) return;
    __edgeDeferredOfflineCtByCmd.set(cid, {
      lastAttemptAt: now,
      acked: !!(prev && prev.acked)
    });
    const payload = {
      server_id: String(process.env.SERVER_ID || process.env.VIRTUS_SERVER_ID || '').trim() || null,
      account_login: String(rec && rec.nome || '').trim() || null,
      thread_key: String(rec && rec.thread_key || '').trim() || null,
      client_message_id: cid,
      status: 'deferred_browser_offline',
      error: String(error || 'browser_offline').slice(0, 500) || 'browser_offline'
    };
    try {
      setTimeout(() => {
        (async () => {
          for (let i = 0; i < __EDGE_DEFERRED_OFFLINE_CT_URLS.length; i += 1) {
            const url = __EDGE_DEFERRED_OFFLINE_CT_URLS[i];
            try {
              if (typeof fetch !== 'function') return;
              const controller = new AbortController();
              const to = setTimeout(() => controller.abort(), 4500);
              let res = null;
              try {
                res = await fetch(url, {
                  method: 'POST',
                  headers: { 'content-type': 'application/json' },
                  body: JSON.stringify(payload),
                  signal: controller.signal
                });
              } finally {
                clearTimeout(to);
              }
              if (res && res.ok) {
                let bodyOk = true;
                try {
                  const j = await res.json();
                  // CT antigo / soft não aplicado: não marcar acked eterno.
                  if (j && j.ok === false) bodyOk = false;
                  if (j && j.soft === false) bodyOk = false;
                } catch {
                  // 200 sem JSON: assume ok (CT novo sempre manda soft:true).
                }
                if (!bodyOk) {
                  __edgeDeferredOfflineCtByCmd.set(cid, {
                    lastAttemptAt: Date.now(),
                    acked: false
                  });
                  continue;
                }
                __edgeDeferredOfflineCtByCmd.set(cid, { lastAttemptAt: Date.now(), acked: true });
                try {
                  __forensicEdgeEmit({
                    account_login: payload.account_login,
                    thread_key: payload.thread_key,
                    flow_stage: 'reverse_command_bus',
                    details: {
                      stage: 'deferred_browser_offline_ct_ok',
                      client_message_id: cid,
                      url
                    }
                  });
                } catch {}
                return;
              }
              // Tenta o próximo host em qualquer falha HTTP (404/5xx).
            } catch {}
          }
        })().catch(() => {});
      }, 0).unref?.();
    } catch {}
  } catch {}
}

/** Reverse ao CT só no dead-letter final (não no meio do requeue). */
function __edgeKickCtReverseDeliveryStatusDeadLetter({ rec, error } = {}) {
  try {
    const cid = String(rec && (rec.client_message_id || rec.id) || '').trim();
    if (!cid) return;
    try { __edgeClearDeferredOfflineCtThrottle(cid); } catch {}
    try { __edgeClearOfflineLogThrottle(cid); } catch {}
    const payload = {
      server_id: String(process.env.SERVER_ID || process.env.VIRTUS_SERVER_ID || '').trim() || null,
      account_login: String(rec && rec.nome || '').trim() || null,
      thread_key: String(rec && rec.thread_key || '').trim() || null,
      client_message_id: cid,
      status: 'error_failed_to_send',
      error: String(error || '').slice(0, 500) || null
    };
    const urls = [
      'https://convenientetecnologia.com/api/attendance/reverse-delivery-status',
      'https://atendimentos.convenientetecnologia.com/api/attendance/reverse-delivery-status'
    ];
    try {
      setTimeout(() => {
        (async () => {
          for (let i = 0; i < urls.length; i += 1) {
            const url = urls[i];
            try {
              if (typeof fetch !== 'function') return;
              const controller = new AbortController();
              const to = setTimeout(() => controller.abort(), 4500);
              let res = null;
              try {
                res = await fetch(url, {
                  method: 'POST',
                  headers: { 'content-type': 'application/json' },
                  body: JSON.stringify(payload),
                  signal: controller.signal
                });
              } finally {
                clearTimeout(to);
              }
              if (res && res.ok) {
                try {
                  __forensicEdgeEmit({
                    account_login: payload.account_login,
                    thread_key: payload.thread_key,
                    flow_stage: 'reverse_command_bus',
                    details: {
                      stage: 'dead_letter_reverse_delivery_ok',
                      client_message_id: cid,
                      url,
                      error: payload.error
                    }
                  });
                } catch {}
                return;
              }
              const st = Number(res && res.status || 0) || 0;
              if (st !== 404) return;
            } catch {}
          }
        })().catch(() => {});
      }, 0).unref?.();
    } catch {}
  } catch {}
}

function __edgeIsDeltaReplyFinalSendStatus(status) {
  const st = String(status || '').trim().toLowerCase();
  return (
    st === 'send_ok' ||
    st === 'duplicate_done_skip' ||
    st === 'facebook_sent' ||
    st === 'sent_to_facebook'
  );
}

function __edgeIsDeltaReplySoftRequeueStatus(status) {
  const st = String(status || '').trim().toLowerCase();
  return (
    st === 'duplicate_inflight_skip' ||
    st === 'queued' ||
    st === 'human_control' ||
    st === 'human_hold'
  );
}

/** Conta com humano no volante: outbox não deve disparar IPC de digitação. */
function __edgeIsProfileHumanHeldSync(nome) {
  const target = String(nome || '').trim();
  if (!target) return false;
  try {
    const desired = __readJsonFileSafe(path.join(__dirname, 'dados', 'desired.json')) || {};
    const d = (desired.perfis && desired.perfis[target]) || desired[target] || null;
    if (d && d.humanHold === true) return true;
  } catch {}
  try {
    const st = __readJsonFileSafe(path.join(__dirname, 'dados', 'status.json'));
    const perfis = (st && Array.isArray(st.perfis)) ? st.perfis : [];
    const p = perfis.find((x) => String(x && x.nome || '').trim() === target);
    if (p && (p.humanControl === true || p.humanHold === true)) return true;
  } catch {}
  return false;
}

function __edgeShouldDeadLetterDeltaReply({ rec, reason, error } = {}) {
  const retryReason = String(reason || '').trim().toLowerCase();
  const retryError = String(error || '').trim().toLowerCase();
  if (__edgeIsNonRetryableDeltaSendError(retryError)) {
    return { deadLetter: true, deadReason: 'send_nonretryable' };
  }
  const nome = String(rec && rec.nome || '').trim();
  const profileMissingFromRoute = retryError === 'profile_not_assigned' || retryError.includes('profile_not_assigned_to_any_worker');
  if (!profileMissingFromRoute) return { deadLetter: false, deadReason: '' };
  const profileExists = __edgeHasProfileInPerfisSync(nome);
  if (profileExists) return { deadLetter: false, deadReason: '' };
  return {
    deadLetter: true,
    deadReason: retryReason || 'ipc_not_ok'
  };
}

const __edgeDeltaReplyMaxRetries = Math.max(
  3,
  Number(
    process.env.EDGE_DELTA_REPLY_MAX_RETRIES
    || process.env.DELTA_REPLY_MAX_RETRIES
    || 30
  ) || 30
);

function __edgeShouldDeadLetterDeltaReplyByRetryBudget({ rec, reason } = {}) {
  const retryReason = String(reason || '').trim().toLowerCase() || 'ipc_not_ok';
  const currentRetryCount = Math.max(0, Number(rec && rec.retry_count || 0) || 0);
  const nextRetryCount = currentRetryCount + 1;
  if (nextRetryCount < __edgeDeltaReplyMaxRetries) {
    return {
      deadLetter: false,
      deadReason: '',
      retryReason,
      currentRetryCount,
      nextRetryCount,
      maxRetries: __edgeDeltaReplyMaxRetries
    };
  }
  return {
    deadLetter: true,
    deadReason: 'retry_exhausted',
    retryReason,
    currentRetryCount,
    nextRetryCount,
    maxRetries: __edgeDeltaReplyMaxRetries
  };
}

function __edgeComputeCmdIdFallback({ nome, thread_key, texto_resposta, client_message_id } = {}) {
  try {
    const base = JSON.stringify({
      nome: String(nome || '').trim(),
      thread_key: String(thread_key || '').trim(),
      texto_resposta: String(texto_resposta || '').replace(/\r/g, ''),
      client_message_id: String(client_message_id || '').trim() || null
    });
    return crypto.createHash('sha1').update(base, 'utf8').digest('hex');
  } catch {
    return String(Date.now());
  }
}

function __edgeNormalizeThreadKeyCandidates(input, primaryThreadKey = '') {
  const primary = String(primaryThreadKey || '').trim();
  const values = Array.isArray(input)
    ? input
    : (typeof input === 'string' ? input.split(/[,\s|;]+/).filter(Boolean) : []);
  const seen = new Set();
  const out = [];
  for (const raw of values) {
    const v = String(raw || '').trim();
    if (!/^\d{12,20}$/.test(v)) continue;
    if (seen.has(v)) continue;
    seen.add(v);
    out.push(v);
  }
  if (primary && /^\d{12,20}$/.test(primary) && !seen.has(primary)) {
    out.unshift(primary);
  } else if (primary && out.length) {
    // Garante thread principal na frente quando já presente.
    out.sort((a, b) => (a === primary ? -1 : (b === primary ? 1 : 0)));
  }
  return out.slice(0, 12);
}

function __edgeEnqueueDeltaReplyToDiskSync({ id, nome, thread_key, texto_resposta, client_message_id, thread_key_candidates, issued_at } = {}) {
  __edgeEnsureDeltaReplyOutboxDirsSync();
  const cmdId = String(id || '').trim() || __edgeComputeCmdIdFallback({ nome, thread_key, texto_resposta, client_message_id });
  const normalizedCandidates = __edgeNormalizeThreadKeyCandidates(thread_key_candidates, thread_key);
  const rec = {
    ts: Date.now(),
    type: 'delta_reply',
    id: cmdId,
    nome: String(nome || '').trim(),
    thread_key: String(thread_key || '').trim(),
    texto_resposta: String(texto_resposta || '').replace(/\r/g, ''),
    client_message_id: String(client_message_id || '').trim() || null,
    ...(issued_at!==undefined?{issued_at:Number(issued_at)}:{}),
    ...(normalizedCandidates.length ? { thread_key_candidates: normalizedCandidates } : {})
  };
  if(__edgeUsesProxyDelivery(rec.nome)) {
    __edgeTrackVirtusReplyPending(rec);
    require('./scripts/virtusDeliveryLedger').stage(rec);
    setImmediate(()=>{try{__edgeRecoverDurableReplies()}catch(error){logger.error('[DELIVERY_RECOVERY]',String(error.message||error))}});
    return cmdId;
  }
  try {
    fs.appendFileSync(EDGE_DELTA_REPLY_OUTBOX_PATH, JSON.stringify(rec) + '\n', 'utf8');
    __edgeTrackVirtusReplyPending(rec);
  } catch {}
  return cmdId;
}

// Scanner do jsonl: lock curto (não espera digitação no Facebook).
let __edgeDeltaReplyPumpScanInFlight = false;
let __edgeDeltaReplyPumpScanStartedAt = 0;
// Compat: repair/truncate antigos ainda zeram este nome.
let __edgeDeltaReplyPumpInFlight = false;
let __edgeDeltaReplyPumpStartedAt = 0;
// 1 envio ativo por conta; N contas em paralelo (como N atendentes).
const __edgeDeltaReplyAccountInFlight = new Map(); // nome -> { startedAt, cmdId, thread_key }
let __edgeDeltaReplyPumpBackoffMs = 500;
const __EDGE_DELTA_REPLY_PUMP_STUCK_MS = Math.max(
  60_000,
  Math.min(10 * 60_000, Number(process.env.EDGE_DELTA_REPLY_PUMP_STUCK_MS || 210_000) || 210_000)
);
const __EDGE_DELTA_REPLY_MAX_PARALLEL = Math.max(
  1,
  Math.min(128, Number(process.env.EDGE_DELTA_REPLY_MAX_PARALLEL || 32) || 32)
);

function __edgeResetDeltaReplyPumpBackoff() {
  __edgeDeltaReplyPumpBackoffMs = 500;
}

function __edgeIncreaseDeltaReplyPumpBackoff() {
  const base = Math.max(500, Number(__edgeDeltaReplyPumpBackoffMs || 500) || 500);
  __edgeDeltaReplyPumpBackoffMs = Math.min(60_000, Math.max(500, Math.floor(base * 1.7)));
}

function __edgeScheduleDeltaReplyPumpRetry() {
  const delay = Math.min(60_000, Math.max(250, Number(__edgeDeltaReplyPumpBackoffMs || 500) || 500));
  try { setTimeout(() => { __edgeKickDeltaReplyPump(); }, delay).unref?.(); } catch {}
}

function __edgeClearStaleDeltaReplyAccountLocksSync() {
  const now = Date.now();
  for (const [nome, meta] of __edgeDeltaReplyAccountInFlight.entries()) {
    const startedAt = Number(meta && meta.startedAt || 0) || 0;
    const ageMs = startedAt ? (now - startedAt) : 0;
    if (startedAt && ageMs >= __EDGE_DELTA_REPLY_PUMP_STUCK_MS) {
      try {
        logger.error(
          `🔴 [OUTBOX] pump_account_stuck_force_unlock nome=${nome} ageMs=${ageMs} thresholdMs=${__EDGE_DELTA_REPLY_PUMP_STUCK_MS} cmd=${String(meta && meta.cmdId || '-')}`
        );
      } catch {}
      try {
        __forensicEdgeEmit({
          account_login: nome || null,
          thread_key: String(meta && meta.thread_key || '').trim() || null,
          flow_stage: 'reverse_command_bus',
          details: {
            stage: 'pump_account_stuck_force_unlock',
            age_ms: ageMs,
            threshold_ms: __EDGE_DELTA_REPLY_PUMP_STUCK_MS,
            cmd_id: String(meta && meta.cmdId || '').trim() || null
          }
        });
      } catch {}
      __edgeDeltaReplyAccountInFlight.delete(nome);
    }
  }
}

function __edgeResetDeltaReplyPumpLocksSync() {
  __edgeDeltaReplyPumpScanInFlight = false;
  __edgeDeltaReplyPumpScanStartedAt = 0;
  __edgeDeltaReplyPumpInFlight = false;
  __edgeDeltaReplyPumpStartedAt = 0;
  __edgeDeltaReplyAccountInFlight.clear();
}

function __edgeIsProfileRuntimeReadySync(nome) {
  const target = String(nome || '').trim();
  if (!target) return false;
  try {
    // Fonte de verdade do painel: desired.active (start-closed zera tudo no boot).
    let wanted;
    try {
      const desired = (fileStore && typeof fileStore.loadDesired === 'function')
        ? (fileStore.loadDesired() || {})
        : (__readJsonFileSafe(path.join(__dirname, 'dados', 'desired.json')) || {});
      const d = desired && desired[target];
      if (d && d.active === true) return true;
      if (d && d.active === false) return false;
      wanted = desired?.perfis?.[target];
    } catch {}
    const st = __readJsonFileSafe(path.join(__dirname, 'dados', 'status.json'));
    const perfis = (st && Array.isArray(st.perfis)) ? st.perfis : [];
    const p = perfis.find((x) => String(x && x.nome || '').trim() === target);
    if (!p) return false;
    // A checked account in scheduled rest can be woken by the direct worker
    // for a ready reply. Do not treat a paused or blocked account as awake.
    if (p.workStatus === 'virtus_rest_scheduled' && p.virtusSchedule?.lastCheckAt > 0 &&
        wanted?.active === true && wanted.virtus !== 'off' && !wanted.humanHold &&
        !p.humanHold && !p.humanControl && !p.provisioningPending && !p.problem &&
        require('./scripts/accountDirectSession').enabled()) return true;
    // Conta fechada/offline: não queimar 180s de IPC — refileira e segue a esteira.
    return !!(p.active === true || p.trabalhando === true);
  } catch {
    return true; // fail-open: tenta IPC
  }
}

const __EDGE_DELTA_REPLY_MAX_AGE_MS = require('./scripts/edgeReplyQueue').MAX_AGE_MS;

/** Lixo que engessa a esteira: local:* antigo / item velho demais. */
function __edgeIsStaleDeltaReplyJunkSync(rec) {
  const id = String(rec && (rec.id || rec.client_message_id) || '').trim();
  const cmid = String(rec && rec.client_message_id || '').trim();
  const ts = require('./scripts/edgeReplyQueue').issuedAt(rec);
  const ageMs = ts > 0 ? (Date.now() - ts) : 0;
  const isLocal = id.startsWith('local:') || cmid.startsWith('local:');
  if (isLocal) return { junk: true, reason: 'stale_local_cmd' };
  if (ts > 0 && ageMs > __EDGE_DELTA_REPLY_MAX_AGE_MS) {
    return { junk: true, reason: 'stale_age_exceeded' };
  }
  return { junk: false, reason: '' };
}

function __edgeTruncateDeltaReplyOutboxSync({ reason = 'manual_truncate' } = {}) {
  __edgeEnsureDeltaReplyOutboxDirsSync();
  let fileSize = 0;
  let bakPath = null;
  try {
    if (fs.existsSync(EDGE_DELTA_REPLY_OUTBOX_PATH)) {
      fileSize = Number(fs.statSync(EDGE_DELTA_REPLY_OUTBOX_PATH).size || 0) || 0;
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      bakPath = path.join(EDGE_DELTA_REPLY_OUTBOX_DIR, `outbox.BAK_${stamp}.jsonl`);
      try { fs.renameSync(EDGE_DELTA_REPLY_OUTBOX_PATH, bakPath); } catch {
        try { fs.copyFileSync(EDGE_DELTA_REPLY_OUTBOX_PATH, bakPath); } catch {}
        try { fs.writeFileSync(EDGE_DELTA_REPLY_OUTBOX_PATH, '', 'utf8'); } catch {}
        bakPath = bakPath;
      }
    }
  } catch {}
  try { fs.writeFileSync(EDGE_DELTA_REPLY_OUTBOX_PATH, '', 'utf8'); } catch {}
  __edgeWriteDeltaReplyCursorSync(0);
  __edgeResetDeltaReplyPumpLocksSync();
  try {
    logger.error(
      `🔴 [OUTBOX] TRUNCATE reason=${reason} old_size=${fileSize} bak=${bakPath || '-'}`
    );
  } catch {}
  try {
    __forensicEdgeEmit({
      account_login: null,
      thread_key: null,
      flow_stage: 'reverse_command_bus',
      details: {
        stage: 'pump_outbox_truncated',
        reason: String(reason || ''),
        old_size: fileSize,
        bak_path: bakPath
      }
    });
  } catch {}
  return { ok: true, old_size: fileSize, bak_path: bakPath, offset: 0 };
}

function __edgeAlignDeltaReplyCursorToNewlineSync(fileSize, roughOffset) {
  const size = Math.max(0, Number(fileSize || 0) || 0);
  let offset = Math.max(0, Math.min(size, Number(roughOffset || 0) || 0));
  if (offset <= 0 || offset >= size) return offset;
  try {
    const fd = fs.openSync(EDGE_DELTA_REPLY_OUTBOX_PATH, 'r');
    try {
      const maxScan = Math.min(1024 * 1024, size - offset);
      const buf = Buffer.allocUnsafe(maxScan);
      const n = fs.readSync(fd, buf, 0, maxScan, offset);
      const txt = buf.slice(0, n).toString('utf8');
      const nl = txt.indexOf('\n');
      if (nl >= 0) offset = offset + Buffer.byteLength(txt.slice(0, nl + 1), 'utf8');
    } finally {
      try { fs.closeSync(fd); } catch {}
    }
  } catch {}
  return Math.max(0, Math.min(size, offset));
}

/** Para outbox gigante: vai pro fim (só processa o que chegar agora), não volta pro byte 0. */
function __edgeSeekDeltaReplyCursorToTailSync(size, { keepBytes = 2 * 1024 * 1024 } = {}) {
  const fileSize = Math.max(0, Number(size || 0) || 0);
  const keep = Math.max(64 * 1024, Math.min(32 * 1024 * 1024, Number(keepBytes || 0) || (2 * 1024 * 1024)));
  const rough = fileSize > keep ? (fileSize - keep) : 0;
  const aligned = __edgeAlignDeltaReplyCursorToNewlineSync(fileSize, rough);
  // Preferência operacional: pular o passado podre e pegar só a cauda recente.
  const target = fileSize > 0 ? Math.max(aligned, Math.max(0, fileSize - keep)) : 0;
  const finalOffset = __edgeAlignDeltaReplyCursorToNewlineSync(fileSize, target);
  __edgeWriteDeltaReplyCursorSync(finalOffset);
  try {
    logger.warn(
      `🟠 [OUTBOX] seek_tail offset=${finalOffset} size=${fileSize} keepBytes=${keep}`
    );
  } catch {}
  try {
    __forensicEdgeEmit({
      account_login: null,
      thread_key: null,
      flow_stage: 'reverse_command_bus',
      details: {
        stage: 'pump_cursor_seek_tail',
        new_offset: finalOffset,
        file_size: fileSize,
        keep_bytes: keep
      }
    });
  } catch {}
  return { offset: finalOffset, clamped: true, fileSize, mode: 'seek_tail' };
}

function __edgeClampDeltaReplyCursorToFileSizeSync(size) {
  const fileSize = Math.max(0, Number(size || 0) || 0);
  const cursor = __edgeReadDeltaReplyCursorSync();
  const offset = Math.max(0, Number(cursor && cursor.offset || 0) || 0);
  if (offset <= fileSize) return { offset, clamped: false, fileSize };
  // Fora do arquivo: NÃO zerar (outbox de centenas de MB). Ir para a cauda.
  return __edgeSeekDeltaReplyCursorToTailSync(fileSize, { keepBytes: 1 * 1024 * 1024 });
}

function __edgeRequeueDeltaReplyRecordSync(rec, { cmdId, reason, error, burnRetry = true, notBefore = null } = {}) {
  try {
    __edgeEnsureDeltaReplyOutboxDirsSync();
    const base = (rec && typeof rec === 'object') ? rec : {};
    const prevRetry = Math.max(0, Number(base.retry_count || 0) || 0);
    const out = {
      ...base,
      ts: Date.now(),
      first_queued_at: require('./scripts/edgeReplyQueue').issuedAt(base) || Date.now(),
      type: 'delta_reply',
      id: String(cmdId || base.id || '').trim() || __edgeComputeCmdIdFallback(base),
      nome: String(base.nome || '').trim(),
      thread_key: String(base.thread_key || '').trim(),
      texto_resposta: String(base.texto_resposta || '').replace(/\r/g, ''),
      client_message_id: String(base.client_message_id || base.id || '').trim() || null,
      retry_count: burnRetry ? (prevRetry + 1) : prevRetry,
      last_retry_reason: String(reason || '').trim() || null,
      last_retry_error: String(error || '').trim() || null
    };
    const nb = Number(notBefore);
    if (Number.isFinite(nb) && nb > Date.now()) out.not_before = Math.floor(nb);
    else {
      try { delete out.not_before; } catch {}
    }
    if(__edgeUsesProxyDelivery(out.nome)) {
      const ledger=require('./scripts/virtusDeliveryLedger');
      ledger.stage(out);
      ledger.snooze({account:out.nome,id:String(out.client_message_id||out.id),error:String(error||reason||'retry'),delayMs:Math.max(4000,(out.not_before||Date.now()+30000)-Date.now())});
      return out;
    }
    fs.appendFileSync(EDGE_DELTA_REPLY_OUTBOX_PATH, JSON.stringify(out) + '\n', 'utf8');
    return out;
  } catch (error) {
    if(__edgeUsesProxyDelivery(String(rec?.nome||'')))throw error;
    return null;
  }
}

function __edgeKickDeltaReplyPump() {
  try {
    __edgeClearStaleDeltaReplyAccountLocksSync();
    if (__edgeDeltaReplyPumpScanInFlight) {
      const startedAt = Number(__edgeDeltaReplyPumpScanStartedAt || 0) || 0;
      const ageMs = startedAt ? (Date.now() - startedAt) : 0;
      // Scanner nunca deveria segurar >30s; força unlock se travar.
      const scanStuckMs = Math.min(__EDGE_DELTA_REPLY_PUMP_STUCK_MS, 45_000);
      if (startedAt && ageMs >= scanStuckMs) {
        try {
          logger.error(
            `🔴 [OUTBOX] pump_scan_stuck_force_unlock ageMs=${ageMs} thresholdMs=${scanStuckMs}`
          );
        } catch {}
        __edgeDeltaReplyPumpScanInFlight = false;
        __edgeDeltaReplyPumpScanStartedAt = 0;
        __edgeDeltaReplyPumpInFlight = false;
        __edgeDeltaReplyPumpStartedAt = 0;
      } else {
        return;
      }
    }
  } catch {}
  try { setTimeout(() => { __edgeRunDeltaReplyPump().catch(() => {}); }, 0).unref?.(); } catch {}
}

function __edgeEmitOutboxReceived(threadKey) {
  try {
    logger.info(
      `🔵 [OUTBOX] Resposta Enviada pro Robô - Chat: ${String(threadKey || '-')} | Status: received_by_edge`
    );
  } catch {}
}

function __edgeEmitVmDeliveryError(threadKey, errorCode) {
  try {
    logger.error(
      `🔴 [ERROR] Falha de Entrega na VM - Chat: ${String(threadKey || '-')} | Erro: ${String(errorCode || 'unknown_error')}`
    );
  } catch {}
}

function __edgeUsesProxyDelivery(account=null) {
  if(require('./scripts/serverConfig').readServerConfigEffective()?.virtus?.proxyEnabled===true)return true;
  const pilot=__readJsonFileSafe(path.join(__dirname,'dados','carrier_v2_private','virtus_pilot.json'));
  return pilot?.enabled===true&&(account===null||pilot.accountId===account);
}

// Recovery reads one durable logical job; it never appends another transport copy.
let __edgeDeliveryMaintenanceAt=0;
function __edgeRecoverDurableReplies() {
  if(!__edgeUsesProxyDelivery())return;
  const ledger=require('./scripts/virtusDeliveryLedger');
  if(Date.now()-__edgeDeliveryMaintenanceAt>=3600000){ledger.maintain?.();__edgeDeliveryMaintenanceAt=Date.now();}
  const eligibility=new Map();
  const eligible=rec=>{
    if(!rec.nome||__edgeDeltaReplyAccountInFlight.has(rec.nome))return false;
    if(!eligibility.has(rec.nome))eligibility.set(rec.nome,__edgeUsesProxyDelivery(rec.nome)&&__edgeIsProfileRuntimeReadySync(rec.nome)&&!__edgeIsProfileHumanHeldSync(rec.nome));
    return eligibility.get(rec.nome);
  };
  for(const rec of [...ledger.listReceipts({limit:32,eligible}),...ledger.listDue({limit:32,eligible})]) {
    const account=String(rec.nome||''),cmdId=String(rec.id||rec.client_message_id||'');
    if(!account||!cmdId)continue;
    if(__edgeDeltaReplyAccountInFlight.has(account)||__edgeDeltaReplyAccountInFlight.size>=__EDGE_DELTA_REPLY_MAX_PARALLEL)continue;
    if(!__edgeUsesProxyDelivery(account)||!__edgeIsProfileRuntimeReadySync(account)||__edgeIsProfileHumanHeldSync(account))continue;
    try {
      ledger.prepareRetry({account,id:String(rec.client_message_id||rec.id),thread:rec.thread_key,text:rec.texto_resposta});
      __edgeDeltaReplyAccountInFlight.set(account,{startedAt:Date.now(),cmdId,thread_key:rec.thread_key});
      void __edgeDispatchDeltaReplySend(rec,cmdId).catch(error=>logger.error('[DELIVERY_RECOVERY]',String(error.message||error)));
    }catch(error){logger.error('[DELIVERY_RECOVERY]',{account,error:String(error.message||error)})}
  }
}
const __edgeDeliveryRecoveryTimer=setInterval(()=>{try{__edgeRecoverDurableReplies()}catch(error){logger.error('[DELIVERY_RECOVERY]',String(error.message||error))}},10000);
__edgeDeliveryRecoveryTimer.unref();

/** Envio Facebook por conta (async). Não bloqueia o scanner das outras contas. */
async function __edgeDispatchDeltaReplySend(rec, cmdId) {
  const accountNome = String(rec && rec.nome || '').trim();
  const threadKey = String(rec && rec.thread_key || '').trim();
  const threadKeyCandidates = __edgeNormalizeThreadKeyCandidates(rec && rec.thread_key_candidates, threadKey);
  try {
    if(require('./scripts/deltaFinalCollectState').blocked(accountNome,threadKey,Number(rec.issued_at)||require('./scripts/deltaFinalCollectState').issuedAt(rec.client_message_id||rec.id))){
      require('./scripts/virtusDeliveryLedger').cancel({account:accountNome,id:String(rec.client_message_id||rec.id)});
      __edgeWriteAckSync(cmdId,{ok:true,status:'canceled_final_collect',sent_to_facebook:false});return;
    }
    __forensicEdgeEmit({
      account_login: accountNome || null,
      thread_key: threadKey || null,
      flow_stage: 'reverse_command_bus',
      details: {
        stage: 'ipc_dispatch_attempt',
        cmd_id: cmdId,
        chars: String(rec && rec.texto_resposta || '').length,
        parallel_in_flight: __edgeDeltaReplyAccountInFlight.size,
        thread_key_candidates_count: threadKeyCandidates.length || 0
      }
    });
    if (!clusterClient || typeof clusterClient.sendWorkerCommand !== 'function') {
      const retryBudgetDecision = __edgeShouldDeadLetterDeltaReplyByRetryBudget({
        rec,
        reason: 'cluster_unavailable'
      });
      if (retryBudgetDecision.deadLetter) {
        __edgeWriteAckSync(cmdId, {
          ok: false,
          dead_letter: true,
          dead_reason: retryBudgetDecision.deadReason,
          error: 'cluster_unavailable',
          account_login: accountNome || null,
          thread_key: threadKey || null
        });
        __edgeKickCtReverseDeliveryStatusDeadLetter({ rec, error: 'cluster_unavailable' });
        __edgeEmitVmDeliveryError(threadKey, 'cluster_unavailable');
        __edgeResetDeltaReplyPumpBackoff();
        return;
      }
      __edgeRequeueDeltaReplyRecordSync(rec, { cmdId, reason: 'cluster_unavailable' });
      __forensicEdgeEmit({
        account_login: accountNome || null,
        thread_key: threadKey || null,
        flow_stage: 'reverse_command_bus',
        details: { stage: 'ipc_dispatch_deferred', cmd_id: cmdId, reason: 'cluster_unavailable' }
      });
      __edgeEmitVmDeliveryError(threadKey, 'cluster_unavailable');
      __edgeIncreaseDeltaReplyPumpBackoff();
      __edgeScheduleDeltaReplyPumpRetry();
      return;
    }

    const r = await clusterClient.sendWorkerCommand(
      'delta-reply-task',
      {
        nome: accountNome,
        thread_key: threadKey,
        texto_resposta: String(rec && rec.texto_resposta || '').replace(/\r/g, ''),
        client_message_id: String(rec && (rec.client_message_id || rec.id) || '').trim() || null,
        ...(threadKeyCandidates.length ? { thread_key_candidates: threadKeyCandidates } : {})
      },
      { timeoutMs: 180000 }
    );
    const workerStatus = String((r && r.status) || '').trim().toLowerCase();
    if(workerStatus==='canceled_final_collect'||r?.ok!==true&&require('./scripts/deltaFinalCollectState').blocked(accountNome,threadKey,Number(rec.issued_at)||require('./scripts/deltaFinalCollectState').issuedAt(rec.client_message_id||rec.id))){
      require('./scripts/virtusDeliveryLedger').cancel({account:accountNome,id:String(rec.client_message_id||rec.id)});
      __edgeWriteAckSync(cmdId,{ok:true,status:'canceled_final_collect',sent_to_facebook:false});return;
    }
    const durableProxy=__edgeUsesProxyDelivery(accountNome);
    const durableReceipt=durableProxy?require('./scripts/virtusDeliveryLedger').read(accountNome,String(rec.client_message_id||rec.id)):null;
    const finalOk = !!(r && r.ok === true) && __edgeIsDeltaReplyFinalSendStatus(workerStatus)&&(!durableProxy||durableReceipt?.state==='confirmed');
    if (finalOk) {
      if(durableProxy)require('./scripts/virtusDeliveryLedger').markReportPending({account:accountNome,id:String(rec.client_message_id||rec.id),error:'receipt_queued_waiting_ct',delayMs:60000});
      __edgeResetDeltaReplyPumpBackoff();
      __edgeWriteAckSync(cmdId, { worker: r || null, final_status: workerStatus });
      __forensicEdgeEmit({
        account_login: accountNome || null,
        thread_key: threadKey || null,
        flow_stage: 'reverse_command_bus',
        details: { stage: 'ipc_dispatch_send_ok', cmd_id: cmdId, status: workerStatus }
      });
      try {
        logger.info(
          `🟢 [OUTBOX] Envio Facebook OK - Chat: ${threadKey || '-'} | Status: ${workerStatus}`
        );
      } catch {}
      __edgeEmitOutboxReceived(threadKey);
      return;
    }

    const retryError = durableProxy&&r?.ok===true&&durableReceipt?.state!=='confirmed'?'virtus_delivery_server_evidence_missing':(r && r.error)
      ? String(r.error)
      : (workerStatus ? workerStatus : 'ipc_not_ok');
    if(durableProxy&&(workerStatus==='reconciliation_required'||require('./scripts/virtusDeliveryLedger').isUncertain(retryError))){
      require('./scripts/virtusDeliveryLedger').defer(rec,retryError);
      __forensicEdgeEmit({account_login:accountNome,thread_key:threadKey,flow_stage:'delivery_reconciliation_required',details:{cmd_id:cmdId,error:retryError}});
      return;
    }
    const softRequeue = __edgeIsDeltaReplySoftRequeueStatus(workerStatus)
      || String(retryError || '').trim().toLowerCase() === 'duplicate_inflight_skip';

    if (__edgeIsInfraWaitDeltaSendError(retryError) || __edgeIsInfraWaitDeltaSendError(workerStatus)) {
      const coolMs = 4_000 + Math.floor(Math.random() * 4_000);
      __edgeRequeueDeltaReplyRecordSync(rec, {
        cmdId,
        reason: 'infra_wait',
        error: retryError,
        burnRetry: false,
        notBefore: Date.now() + coolMs
      });
      try { __edgeKickCtDeferredBrowserOffline({ rec, error: retryError }); } catch {}
      __forensicEdgeEmit({
        account_login: accountNome || null,
        thread_key: threadKey || null,
        flow_stage: 'reverse_command_bus',
        details: {
          stage: 'ipc_dispatch_infra_wait',
          cmd_id: cmdId,
          error: retryError,
          cool_ms: coolMs,
          burn_retry: false
        }
      });
      __edgeScheduleDeltaReplyPumpRetry();
      return;
    }

    if (softRequeue) {
      __edgeRequeueDeltaReplyRecordSync(rec, {
        cmdId,
        reason: workerStatus || 'soft_requeue',
        error: retryError,
        burnRetry: false
      });
      __forensicEdgeEmit({
        account_login: accountNome || null,
        thread_key: threadKey || null,
        flow_stage: 'reverse_command_bus',
        details: {
          stage: 'ipc_dispatch_soft_requeue',
          cmd_id: cmdId,
          reason: workerStatus || 'soft_requeue',
          error: retryError
        }
      });
      __edgeIncreaseDeltaReplyPumpBackoff();
      __edgeScheduleDeltaReplyPumpRetry();
      return;
    }

    const deadLetterDecision = __edgeShouldDeadLetterDeltaReply({
      rec,
      reason: 'ipc_not_ok',
      error: retryError
    });
    if (deadLetterDecision.deadLetter) {
      __edgeWriteAckSync(cmdId, {
        ok: false,
        dead_letter: true,
        dead_reason: deadLetterDecision.deadReason || 'ipc_not_ok',
        error: retryError || 'profile_not_assigned',
        account_login: accountNome || null,
        thread_key: threadKey || null
      });
      __forensicEdgeEmit({
        account_login: accountNome || null,
        thread_key: threadKey || null,
        flow_stage: 'reverse_command_bus',
        details: {
          stage: 'ipc_dispatch_dead_letter',
          cmd_id: cmdId,
          reason: deadLetterDecision.deadReason || 'ipc_not_ok',
          error: retryError || 'profile_not_assigned',
          retry_count: Math.max(0, Number(rec && rec.retry_count || 0) || 0)
        }
      });
      __edgeKickCtReverseDeliveryStatusDeadLetter({
        rec,
        error: retryError || 'profile_not_assigned'
      });
      __edgeEmitVmDeliveryError(threadKey, retryError || 'ipc_not_ok');
      __edgeResetDeltaReplyPumpBackoff();
      return;
    }
    const retryBudgetDecision = __edgeShouldDeadLetterDeltaReplyByRetryBudget({
      rec,
      reason: 'ipc_not_ok'
    });
    const isRoutingFail = __edgeIsRoutingDeltaSendError(retryError);
    // Rota/pessoal: NÃO dead-letter por budget — só rotaciona (stale/junk ainda limpa ~6h).
    if (!isRoutingFail && retryBudgetDecision.deadLetter) {
      __edgeWriteAckSync(cmdId, {
        ok: false,
        dead_letter: true,
        dead_reason: retryBudgetDecision.deadReason,
        error: retryError || 'ipc_not_ok',
        account_login: accountNome || null,
        thread_key: threadKey || null
      });
      __forensicEdgeEmit({
        account_login: accountNome || null,
        thread_key: threadKey || null,
        flow_stage: 'reverse_command_bus',
        details: {
          stage: 'ipc_dispatch_dead_letter',
          cmd_id: cmdId,
          reason: retryBudgetDecision.deadReason,
          error: retryError || 'ipc_not_ok',
          retry_count: retryBudgetDecision.nextRetryCount,
          max_retries: retryBudgetDecision.maxRetries
        }
      });
      __edgeKickCtReverseDeliveryStatusDeadLetter({
        rec,
        error: retryError || 'ipc_not_ok'
      });
      __edgeEmitVmDeliveryError(threadKey, retryError || 'ipc_not_ok');
      __edgeResetDeltaReplyPumpBackoff();
      return;
    }

    // Falha de rota (chat pessoal / Continuar / guard): fim da fila + cool-off.
    // Não queima budget — libera a conta p/ outros leads; item volta depois do cool.
    const rotateNotBefore = isRoutingFail ? (Date.now() + __EDGE_ROUTING_ROTATE_COOL_MS) : null;
    __edgeRequeueDeltaReplyRecordSync(rec, {
      cmdId,
      reason: isRoutingFail ? 'routing_rotate' : 'ipc_not_ok',
      error: retryError,
      burnRetry: isRoutingFail ? false : true,
      notBefore: rotateNotBefore
    });
    __forensicEdgeEmit({
      account_login: accountNome || null,
      thread_key: threadKey || null,
      flow_stage: 'reverse_command_bus',
      details: {
        stage: isRoutingFail ? 'ipc_dispatch_routing_rotate' : 'ipc_dispatch_deferred',
        cmd_id: cmdId,
        reason: isRoutingFail ? 'routing_rotate' : 'ipc_not_ok',
        error: retryError,
        not_before: rotateNotBefore || null,
        cool_ms: isRoutingFail ? __EDGE_ROUTING_ROTATE_COOL_MS : null
      }
    });
    __edgeEmitVmDeliveryError(threadKey, retryError || 'ipc_not_ok');
    __edgeIncreaseDeltaReplyPumpBackoff();
    __edgeScheduleDeltaReplyPumpRetry();
  } catch (e) {
    const retryBudgetDecision = __edgeShouldDeadLetterDeltaReplyByRetryBudget({
      rec,
      reason: 'ipc_error'
    });
    if (retryBudgetDecision.deadLetter) {
      const ipcErr = e && e.message ? String(e.message) : String(e);
      __edgeWriteAckSync(cmdId, {
        ok: false,
        dead_letter: true,
        dead_reason: retryBudgetDecision.deadReason,
        error: ipcErr,
        account_login: accountNome || null,
        thread_key: threadKey || null
      });
      __forensicEdgeEmit({
        account_login: accountNome || null,
        thread_key: threadKey || null,
        flow_stage: 'reverse_command_bus',
        details: {
          stage: 'ipc_dispatch_dead_letter',
          cmd_id: cmdId,
          reason: retryBudgetDecision.deadReason,
          error: ipcErr,
          retry_count: retryBudgetDecision.nextRetryCount,
          max_retries: retryBudgetDecision.maxRetries
        }
      });
      __edgeKickCtReverseDeliveryStatusDeadLetter({ rec, error: ipcErr });
      __edgeEmitVmDeliveryError(threadKey, ipcErr);
      __edgeResetDeltaReplyPumpBackoff();
      return;
    }
    __edgeRequeueDeltaReplyRecordSync(rec, {
      cmdId,
      reason: 'ipc_error',
      error: e && e.message ? String(e.message) : String(e)
    });
    __forensicEdgeEmit({
      account_login: accountNome || null,
      thread_key: threadKey || null,
      flow_stage: 'reverse_command_bus',
      details: {
        stage: 'ipc_dispatch_deferred',
        cmd_id: cmdId,
        reason: 'ipc_error',
        error: e && e.message ? String(e.message) : String(e)
      }
    });
    __edgeEmitVmDeliveryError(threadKey, e && e.message ? String(e.message) : String(e));
    __edgeIncreaseDeltaReplyPumpBackoff();
    __edgeScheduleDeltaReplyPumpRetry();
  } finally {
    if (accountNome) {
      const cur = __edgeDeltaReplyAccountInFlight.get(accountNome);
      if (cur && String(cur.cmdId || '') === String(cmdId || '')) {
        __edgeDeltaReplyAccountInFlight.delete(accountNome);
      }
    }
    try { __edgeKickDeltaReplyPump(); } catch {}
  }
}

let __edgeReplyCompactedAt = 0;
function __edgeMaintainReplyOutboxSync() {
  if (__edgeDeltaReplyAccountInFlight.size || Date.now() - __edgeReplyCompactedAt < 600000) return;
  const now = Date.now();
  __edgeReplyCompactedAt = now;
  try {
    const result = require('./scripts/edgeReplyQueue').compact({
      file: EDGE_DELTA_REPLY_OUTBOX_PATH, cursorFile: EDGE_DELTA_REPLY_OUTBOX_CURSOR_PATH, now,
      isDone: rec => __edgeHasAckSync(rec.id) || __edgeHasAckSync(rec.client_message_id),
      onRemoved: rec => { try { require('./scripts/virtusReplyPending').settle(rec.id); } catch {} },
      onExpired: rec => {
        __edgeWriteAckSync(rec.id, {ok:false,dead_letter:true,dead_reason:'stale_age_exceeded'});
        __edgeKickCtReverseDeliveryStatusDeadLetter({rec,error:'stale_age_exceeded'});
      }
    });
    __forensicEdgeEmit({flow_stage:'reply_queue_maintenance',details:result});
  } catch (error) {
    __edgeReplyCompactedAt = now - 540000;
    __forensicEdgeEmit({flow_stage:'reply_queue_maintenance_failed',details:{error:String(error.message||error)}});
  }
}

async function __edgeRunDeltaReplyPump() {
  if (__edgeDeltaReplyPumpScanInFlight) return;
  __edgeDeltaReplyPumpScanInFlight = true;
  __edgeDeltaReplyPumpScanStartedAt = Date.now();
  __edgeDeltaReplyPumpInFlight = true;
  __edgeDeltaReplyPumpStartedAt = __edgeDeltaReplyPumpScanStartedAt;
  try {
    __edgeEnsureDeltaReplyOutboxDirsSync();
    __edgeMaintainReplyOutboxSync();
    __edgeClearStaleDeltaReplyAccountLocksSync();
    const __edgeDeferredOnceInRun = new Set();
    // A pass owns the existing bytes only. Retried jobs go to the next pass;
    // a held account must never make the scanner chase its own appended tail.
    const scanEnd = fs.existsSync(EDGE_DELTA_REPLY_OUTBOX_PATH) ? fs.statSync(EDGE_DELTA_REPLY_OUTBOX_PATH).size : 0;
    let scanned = 0;
    let dispatchedThisScan = 0;
    let offlineDeferredThisScan = 0;
    while (true) {
      if (!fs.existsSync(EDGE_DELTA_REPLY_OUTBOX_PATH)) break;
      let fd = null;
      try {
        fd = fs.openSync(EDGE_DELTA_REPLY_OUTBOX_PATH, 'r');
        const stat = fs.fstatSync(fd);
        const size = Number(stat && stat.size || 0) || 0;
        const clamped = __edgeClampDeltaReplyCursorToFileSizeSync(size);
        const offset = Math.max(0, Number(clamped.offset || 0) || 0);
        if (offset >= Math.min(size, scanEnd)) break;

        const maxChunk = 64 * 1024;
        const toRead = Math.min(maxChunk, Math.min(size, scanEnd) - offset);
        const buf = Buffer.allocUnsafe(toRead);
        const bytes = fs.readSync(fd, buf, 0, toRead, offset);
        const txt = buf.slice(0, bytes).toString('utf8');
        const nl = txt.indexOf('\n');
        if (nl === -1) break;
        const line = txt.slice(0, nl).trim();
        const nextOffset = offset + Buffer.byteLength(txt.slice(0, nl + 1), 'utf8');
        if (!line) { __edgeWriteDeltaReplyCursorSync(nextOffset); continue; }

        let rec = null;
        try { rec = JSON.parse(line); } catch { rec = null; }
        if (!rec || String(rec.type || '').trim() !== 'delta_reply') {
          __edgeWriteDeltaReplyCursorSync(nextOffset);
          continue;
        }

        const cmdId = String(rec.id || '').trim() || __edgeComputeCmdIdFallback(rec);
        if (__edgeHasAckSync(cmdId)) {
          try { require('./scripts/virtusReplyPending').settle(cmdId); } catch {}
          try { __edgeClearDeferredOfflineCtThrottle(cmdId); } catch {}
          try { __edgeClearOfflineLogThrottle(cmdId); } catch {}
          __edgeWriteDeltaReplyCursorSync(nextOffset);
          continue;
        }

        const logicalKey = JSON.stringify([rec.nome, rec.client_message_id || cmdId]);
        if (__edgeDeferredOnceInRun.has(logicalKey)) {
          __edgeWriteDeltaReplyCursorSync(nextOffset);
          continue;
        }
        const junk = __edgeIsStaleDeltaReplyJunkSync(rec);
        __edgeTrackVirtusReplyPending(rec);
        if (junk && junk.junk) {
          try { __edgeClearDeferredOfflineCtThrottle(cmdId); } catch {}
          try { __edgeClearOfflineLogThrottle(cmdId); } catch {}
          __edgeWriteAckSync(cmdId, {
            ok: false,
            dead_letter: true,
            dead_reason: junk.reason,
            account_login: String(rec.nome || '').trim() || null,
            thread_key: String(rec.thread_key || '').trim() || null
          });
          __edgeWriteDeltaReplyCursorSync(nextOffset);
          try {
            logger.warn(
              `🟠 [OUTBOX] skip_junk reason=${junk.reason} cmd=${cmdId} nome=${String(rec.nome || '-')}`
            );
          } catch {}
          __forensicEdgeEmit({
            account_login: String(rec.nome || '').trim() || null,
            thread_key: String(rec.thread_key || '').trim() || null,
            flow_stage: 'reverse_command_bus',
            details: { stage: 'ipc_dispatch_dead_letter', cmd_id: cmdId, reason: junk.reason }
          });
          continue;
        }

        const accountNome = String(rec.nome || '').trim();
        const deliveryRecord=accountNome&&__edgeUsesProxyDelivery(accountNome)&&(rec.client_message_id||rec.id)?require('./scripts/virtusDeliveryLedger').read(accountNome,String(rec.client_message_id||rec.id)):null;
        if(deliveryRecord?.state==='reconciliation_required'){
          require('./scripts/virtusDeliveryLedger').defer(rec,'virtus_delivery_reconciliation_required');
          __edgeWriteDeltaReplyCursorSync(nextOffset);
          continue;
        }


        // Cool-off de rota: item falhou abrir chat → fica no fim; não monopoliza a conta.
        // Reaction delays from either previous policy must not survive restart.
        // Preserve real transport/offline backoffs; CT alone schedules replies.
        const legacyReactionWait = (rec.last_retry_reason === 'virtus_reaction_pending' ||
          rec.last_retry_reason === 'routing_rotate_wait' && rec.last_retry_error === 'virtus_reaction_pending');
        const notBeforeMs = legacyReactionWait ? 0 : (Number(rec.not_before || 0) || 0);
        if (notBeforeMs > Date.now()) {
          __edgeDeferredOnceInRun.add(logicalKey);
          __edgeRequeueDeltaReplyRecordSync(rec, {
            cmdId,
            reason: 'routing_rotate_wait',
            error: String(rec.last_retry_error || 'routing_cool').trim() || 'routing_cool',
            burnRetry: false,
            notBefore: notBeforeMs
          });
          __edgeWriteDeltaReplyCursorSync(nextOffset);
          __forensicEdgeEmit({
            account_login: accountNome || null,
            thread_key: String(rec.thread_key || '').trim() || null,
            flow_stage: 'reverse_command_bus',
            details: {
              stage: 'ipc_dispatch_routing_rotate_wait',
              cmd_id: cmdId,
              not_before: notBeforeMs,
              wait_ms: Math.max(0, notBeforeMs - Date.now())
            }
          });
          continue;
        }

        if (accountNome && !__edgeIsProfileRuntimeReadySync(accountNome)) {
          // Conta fechada/noite: NÃO queimar a mensagem.
          // One logical retry is kept for the next bounded pass. Other accounts
          // continue now, including when this account is offline or human held.
          const lastOfflineReason = String(rec.last_retry_reason || '').trim();
          const recTs = Number(rec.ts || 0) || 0;
          const recAgeMs = recTs > 0 ? (Date.now() - recTs) : 0;
          const offlineCoolMs = Math.max(
            15_000,
            Math.min(60_000, Number(__edgeDeltaReplyPumpBackoffMs || 15_000) || 15_000)
          );
          if (lastOfflineReason === 'profile_runtime_not_ready' && recTs > 0 && recAgeMs < offlineCoolMs) {
            try { __edgeKickCtDeferredBrowserOffline({ rec }); } catch {}
          }
          __edgeDeferredOnceInRun.add(logicalKey);
          offlineDeferredThisScan += 1;
          __edgeRequeueDeltaReplyRecordSync(rec, {
            cmdId,
            reason: 'profile_runtime_not_ready',
            error: 'profile_runtime_not_ready',
            burnRetry: false
          });
          __edgeWriteDeltaReplyCursorSync(nextOffset);
          try { __edgeKickCtDeferredBrowserOffline({ rec }); } catch {}
          __forensicEdgeEmit({
            account_login: accountNome || null,
            thread_key: String(rec.thread_key || '').trim() || null,
            flow_stage: 'reverse_command_bus',
            details: {
              stage: 'ipc_dispatch_deferred_offline',
              cmd_id: cmdId,
              reason: 'profile_runtime_not_ready_requeue',
              burn_retry: false,
              ct_soft_status: 'deferred_browser_offline'
            }
          });
          try {
            const nowLog = Date.now();
            __edgePruneOfflineLogThrottle(nowLog);
            const lastLog = Number(__edgeOfflineLogAtByCmd.get(cmdId) || 0) || 0;
            if (!lastLog || (nowLog - lastLog) >= __EDGE_OFFLINE_LOG_THROTTLE_MS) {
              __edgeOfflineLogAtByCmd.set(cmdId, nowLog);
              logger.info(
                `🟠 [OUTBOX] conta offline — refileira até abrir nome=${accountNome} cmd=${cmdId}`
              );
            }
          } catch {}
          if (offlineDeferredThisScan >= __EDGE_OFFLINE_DEFER_PER_SCAN_CAP) {
            offlineDeferredThisScan = 0;
            await new Promise(setImmediate);
          }
          // Segue o scan: outras contas podem estar ready.
          continue;
        }

        // Humano invocado: browser do operador — não disparar digitação; refileira soft.
        if (accountNome && __edgeIsProfileHumanHeldSync(accountNome)) {
          __edgeDeferredOnceInRun.add(logicalKey);
          __edgeRequeueDeltaReplyRecordSync(rec, {
            cmdId,
            reason: 'human_control',
            error: 'human_control',
            burnRetry: false
          });
          __edgeWriteDeltaReplyCursorSync(nextOffset);
          __forensicEdgeEmit({
            account_login: accountNome || null,
            thread_key: String(rec.thread_key || '').trim() || null,
            flow_stage: 'reverse_command_bus',
            details: {
              stage: 'ipc_dispatch_deferred_human_hold',
              cmd_id: cmdId,
              reason: 'human_control',
              burn_retry: false
            }
          });
          try {
            const nowLog = Date.now();
            __edgePruneOfflineLogThrottle(nowLog);
            const lastLog = Number(__edgeOfflineLogAtByCmd.get(cmdId) || 0) || 0;
            if (!lastLog || (nowLog - lastLog) >= __EDGE_OFFLINE_LOG_THROTTLE_MS) {
              __edgeOfflineLogAtByCmd.set(cmdId, nowLog);
              logger.info(
                `🟠 [OUTBOX] humano invocado — refileira nome=${accountNome} cmd=${cmdId}`
              );
            }
          } catch {}
          continue;
        }

        // Teto de paralelismo: para o scan sem consumir; quando um envio termina, kick libera slot.
        if (__edgeDeltaReplyAccountInFlight.size >= __EDGE_DELTA_REPLY_MAX_PARALLEL) {
          __forensicEdgeEmit({
            account_login: accountNome || null,
            thread_key: String(rec.thread_key || '').trim() || null,
            flow_stage: 'reverse_command_bus',
            details: {
              stage: 'ipc_dispatch_paused_max_parallel',
              cmd_id: cmdId,
              parallel_in_flight: __edgeDeltaReplyAccountInFlight.size,
              max_parallel: __EDGE_DELTA_REPLY_MAX_PARALLEL
            }
          });
          break;
        }

        // Conta já digitando: refileira 1x e segue OUTRAS contas neste mesmo scan.
        if (accountNome && __edgeDeltaReplyAccountInFlight.has(accountNome)) {
          __edgeDeferredOnceInRun.add(logicalKey);
          __edgeRequeueDeltaReplyRecordSync(rec, {
            cmdId,
            reason: 'account_send_inflight',
            error: 'account_send_inflight',
            burnRetry: false
          });
          __edgeWriteDeltaReplyCursorSync(nextOffset);
          __forensicEdgeEmit({
            account_login: accountNome || null,
            thread_key: String(rec.thread_key || '').trim() || null,
            flow_stage: 'reverse_command_bus',
            details: {
              stage: 'ipc_dispatch_deferred_parallel',
              cmd_id: cmdId,
              reason: 'account_send_inflight',
              parallel_in_flight: __edgeDeltaReplyAccountInFlight.size,
              max_parallel: __EDGE_DELTA_REPLY_MAX_PARALLEL
            }
          });
          continue;
        }

        // Claim: avança cursor já; envio roda em paralelo sem travar as outras contas.
        if(__edgeUsesProxyDelivery(accountNome)) {
          const ledger=require('./scripts/virtusDeliveryLedger');
          ledger.stage(rec);
          ledger.prepareRetry({account:accountNome,id:String(rec.client_message_id||rec.id),thread:rec.thread_key,text:rec.texto_resposta});
        }
        // Runtime ready: libera throttle do soft-status (se voltar offline, CT é avisado de novo).
        try { __edgeClearDeferredOfflineCtThrottle(cmdId); } catch {}
        try { __edgeClearOfflineLogThrottle(cmdId); } catch {}
        __edgeDeltaReplyAccountInFlight.set(accountNome || `__anon:${cmdId}`, {
          startedAt: Date.now(),
          cmdId,
          thread_key: String(rec.thread_key || '').trim() || null
        });
        __edgeWriteDeltaReplyCursorSync(nextOffset);
        dispatchedThisScan += 1;
        try {
          logger.info(
            `🟣 [OUTBOX] dispatch_parallel nome=${accountNome || '-'} chat=${String(rec.thread_key || '-')} in_flight=${__edgeDeltaReplyAccountInFlight.size}/${__EDGE_DELTA_REPLY_MAX_PARALLEL} cmd=${cmdId}`
          );
        } catch {}
        void __edgeDispatchDeltaReplySend(rec, cmdId).catch(() => {});
        continue;
      } finally {
        try { if (fd) fs.closeSync(fd); } catch {}
        if (++scanned % 64 === 0) await new Promise(setImmediate);
      }
    }
    if (__edgeDeferredOnceInRun.size) {
      __edgeIncreaseDeltaReplyPumpBackoff();
      __edgeScheduleDeltaReplyPumpRetry();
    }
    if (dispatchedThisScan > 0) {
      try {
        logger.info(
          `🟣 [OUTBOX] scan_done dispatched=${dispatchedThisScan} still_in_flight=${__edgeDeltaReplyAccountInFlight.size}`
        );
      } catch {}
    }
  } finally {
    __edgeDeltaReplyPumpScanInFlight = false;
    __edgeDeltaReplyPumpScanStartedAt = 0;
    __edgeDeltaReplyPumpInFlight = false;
    __edgeDeltaReplyPumpStartedAt = 0;
  }
}

// Barramento Universal de Comandos (Tacada 1): execução síncrona + resposta 200
app.post('/api/infra/command-bus', async (req, res) => {
  try {
    const payload = (req && req.body && typeof req.body === 'object') ? req.body : {};
    const commands = Array.isArray(payload.commands) ? payload.commands : null;
    if (!commands) return res.status(400).json({ ok: false, error: 'missing_commands_array' });

    // =============================
    // FUSÃO OPERACIONAL (FASE 2):
    // Intercepta comandos Delta de resposta (Messenger) e entrega por IPC ao worker dono da conta.
    // =============================
    const incoming = commands.filter(Boolean);
    const results = new Array(incoming.length);
    const normal = [];
    const normalIdx = [];
    // OBS: delta_reply agora é aceito de forma ultra-rápida (ack HTTP imediato),
    // e processado por outbox em background (durável).

    for (let i = 0; i < incoming.length; i++) {
      const cmd = incoming[i] && typeof incoming[i] === 'object' ? incoming[i] : {};
      // O CT push-only transporta o corpo em `data`; handlers legados usam
      // `payload`. Normalize uma vez antes de qualquer dispatch para que
      // comandos administrativos não percam seus parâmetros silenciosamente.
      if (!cmd.payload && cmd.data && typeof cmd.data === 'object') {
        cmd.payload = cmd.data;
      }
      const t = String(cmd.type || '').trim();
      if(t==='delta_final_collect'){
        const p=cmd.payload||{};
        try{
          if(!p.account_login||!/^\d{12,20}$/.test(p.thread_key)||!Number.isFinite(p.started_at)||!Number.isFinite(p.expires_at)||p.expires_at<=Date.now()||p.expires_at>Date.now()+60000)throw Error('final_collect_invalid_request');
          require('./scripts/deltaFinalCollectState').mark(p.account_login,p.thread_key,p.started_at);
          const out=await clusterClient.sendWorkerCommand('delta-final-collect-task',p,{timeoutMs:Math.max(1000,p.expires_at-Date.now()+1000)});
          results[i]={id:cmd.id,type:t,ok:out?.ok===true,details:out};
        }catch(e){results[i]={id:cmd.id,type:t,ok:false,error:String(e.message||e).slice(0,200)}}
        continue;
      }
      if (t === 'delta_reject') {
        const nome = String(cmd.nome || cmd.account_login || cmd.profile || cmd.profileName || '').trim();
        const thread_key = String(cmd.thread_key || cmd.threadKey || cmd.customer_conversation_ref || cmd.conversation_ref || '').trim();
        const cmdId = String(cmd && cmd.id ? cmd.id : '').trim() || `delta_reject:${nome}:${thread_key}`;
        if (!nome || !thread_key) {
          __forensicEdgeEmit({
            account_login: nome || null,
            thread_key: thread_key || null,
            flow_stage: 'reverse_command_bus',
            details: { stage: 'delta_reject_rejected', reason: 'missing_fields', has_nome: !!nome, has_thread_key: !!thread_key }
          });
          results[i] = { id: cmdId, type: 'delta_reject', ok: false, error: 'missing_nome_or_thread_key' };
          continue;
        }
        const markResult = __edgeMarkDeltaRejectedThreadSync({
          nome,
          thread_key,
          status: EDGE_DELTA_REJECT_STATUS,
          ts: Number(cmd && cmd.ts || Date.now()) || Date.now()
        });
        if (!(markResult && markResult.ok)) {
          __forensicEdgeEmit({
            account_login: nome || null,
            thread_key: thread_key || null,
            flow_stage: 'reverse_command_bus',
            details: {
              stage: 'delta_reject_persist_failed',
              reason: String(markResult && markResult.error || 'persist_failed'),
              file_path: String(markResult && markResult.filePath || '') || null
            }
          });
          results[i] = {
            id: cmdId,
            type: 'delta_reject',
            ok: false,
            error: String(markResult && markResult.error || 'persist_failed')
          };
          continue;
        }
        __forensicEdgeEmit({
          account_login: nome,
          thread_key,
          flow_stage: 'reverse_command_bus',
          details: {
            stage: 'delta_reject_recorded',
            cmd_id: cmdId,
            status: EDGE_DELTA_REJECT_STATUS,
            file_path: String(markResult.filePath || '') || null
          }
        });
        results[i] = {
          id: cmdId,
          type: 'delta_reject',
          ok: true,
          status: 'recorded_in_chats_respondidos_delta',
          recorded_at: Number(markResult.updated_at_ms || 0) || 0
        };
        continue;
      }
      if (t === 'delta_reply') {
        const nome = String(cmd.nome || '').trim();
        const thread_key = String(cmd.thread_key || '').trim();
        const texto_resposta = String(cmd.texto_resposta || '').replace(/\r/g, '');
        const thread_key_candidates = __edgeNormalizeThreadKeyCandidates(
          cmd.thread_key_candidates || cmd.threadKeyCandidates || cmd.candidate_thread_keys || [],
          thread_key
        );
        if (!nome || !thread_key || !texto_resposta) {
          __forensicEdgeEmit({
            account_login: nome || null,
            thread_key: thread_key || null,
            flow_stage: 'reverse_command_bus',
            details: { stage: 'delta_reply_rejected', reason: 'missing_fields', has_nome: !!nome, has_thread_key: !!thread_key, chars: texto_resposta.length }
          });
          results[i] = { id: cmd && cmd.id ? String(cmd.id) : null, type: 'delta_reply', ok: false, error: 'missing_nome_or_thread_key_or_texto_resposta' };
          continue;
        }
        const profileExistsNow = __edgeHasProfileInPerfisSync(nome);
        if (!profileExistsNow) {
          __forensicEdgeEmit({
            account_login: nome || null,
            thread_key: thread_key || null,
            flow_stage: 'reverse_command_bus',
            details: { stage: 'delta_reply_rejected', reason: 'profile_not_found', has_nome: !!nome, has_thread_key: !!thread_key, chars: texto_resposta.length }
          });
          results[i] = { id: cmd && cmd.id ? String(cmd.id) : null, type: 'delta_reply', ok: false, error: 'profile_not_found' };
          continue;
        }
        const clientMessageId = String(cmd.client_message_id || cmd.clientMessageId || cmd.id || '').trim() || null;
        const edgeCmdId = String(cmd.edge_cmd_id || cmd.edgeCmdId || cmd.id || clientMessageId || '').trim() || clientMessageId;
        try { __edgeForgetInfraDeadLetterAckSync(edgeCmdId); } catch {}

        __forensicEdgeEmit({
          account_login: nome,
          thread_key,
          flow_stage: 'reverse_command_bus',
          details: {
            stage: 'delta_reply_received',
            cmd_id: String(cmd && cmd.id || clientMessageId || '') || null,
            chars: texto_resposta.length,
            thread_key_candidates_count: thread_key_candidates.length || 0
          }
        });
        const cmdId = __edgeEnqueueDeltaReplyToDiskSync({
          id: edgeCmdId || clientMessageId,
          nome,
          thread_key,
          texto_resposta,
          client_message_id: clientMessageId,
          issued_at:cmd.issued_at??cmd.issuedAt,
          thread_key_candidates
        });
        try { forensicLog('EDGE_DELTA', 'delta_reply_received_by_edge', { id: cmdId, nome, thread_key, chars: texto_resposta.length }); } catch {}
        try {
          logger.info(
            `🟡 [OUTBOX] Recebido do CT (disco) - Conta: ${nome} | Chat: ${thread_key} | cmd=${cmdId} | chars=${texto_resposta.length}`
          );
        } catch {}
        __forensicEdgeEmit({
          account_login: nome,
          thread_key,
          flow_stage: 'reverse_command_bus',
          details: {
            stage: 'delta_reply_enqueued',
            cmd_id: cmdId,
            client_message_id: clientMessageId,
            thread_key_candidates_count: thread_key_candidates.length || 0
          }
        });
        __edgeKickDeltaReplyPump();
        results[i] = {
          id: cmdId,
          type: 'delta_reply',
          ok: true,
          status: 'received_by_edge'
        };
        continue;
      }

      if (t === 'delta_force_city_collect') {
        const p = (cmd.payload && typeof cmd.payload === 'object')
          ? cmd.payload
          : ((cmd.data && typeof cmd.data === 'object') ? cmd.data : {});
        const nome = String(p.account_login || p.accountLogin || cmd.nome || '').trim();
        const thread_key = String(p.thread_key || p.threadKey || cmd.thread_key || '').trim();
        const item_link = String(p.item_link || p.itemLink || '').trim();
        const ticket_id = Number(p.ticket_id || p.ticketId || 0) || 0;
        const cmdId = String(cmd && cmd.id ? cmd.id : '').trim()
          || `delta_force_city_collect:${nome}:${thread_key}:${ticket_id || 0}`;
        const ipcTimeoutMs = Math.max(
          45_000,
          Math.min(180_000, Number(p.ipc_timeout_ms || p.ipcTimeoutMs || 130_000) || 130_000)
        );

        if (!nome || !thread_key) {
          __forensicEdgeEmit({
            account_login: nome || null,
            thread_key: thread_key || null,
            flow_stage: 'reverse_command_bus',
            details: { stage: 'delta_force_city_collect_rejected', reason: 'missing_fields' }
          });
          results[i] = {
            id: cmdId,
            type: 'delta_force_city_collect',
            ok: false,
            error: 'missing_account_or_thread',
            details: null
          };
          continue;
        }

        let liveOut = null;
        if (clusterClient && typeof clusterClient.sendWorkerCommand === 'function') {
          try {
            __forensicEdgeEmit({
              account_login: nome,
              thread_key,
              flow_stage: 'reverse_command_bus',
              details: {
                stage: 'delta_force_city_collect_ipc_attempt',
                cmd_id: cmdId,
                has_link: !!(item_link && /marketplace\/item\//i.test(item_link)),
                ticket_id: ticket_id || null
              }
            });
            liveOut = await clusterClient.sendWorkerCommand(
              'delta-force-city-collect-task',
              {
                nome,
                thread_key,
                item_link: item_link || null,
                ticket_id,
                timeoutMs: Math.max(12_000, Number(p.timeoutMs || 20_000) || 20_000),
                attempts: Math.max(1, Math.min(5, Number(p.attempts || 3) || 3)),
                link_attempts: Math.max(1, Math.min(4, Number(p.link_attempts || 3) || 3)),
              },
              { timeoutMs: ipcTimeoutMs }
            );
          } catch (e) {
            liveOut = {
              ok: false,
              error: (e && e.message) ? String(e.message) : 'ipc_force_collect_exception',
              account_login: nome,
              thread_key,
              item_link: item_link || null,
            };
          }
        } else {
          liveOut = {
            ok: false,
            error: 'cluster_unavailable',
            account_login: nome,
            thread_key,
            item_link: item_link || null,
          };
        }

        if (liveOut && liveOut.ok === true && String(liveOut.cidade || '').trim()) {
          __forensicEdgeEmit({
            account_login: nome,
            thread_key,
            flow_stage: 'reverse_command_bus',
            details: {
              stage: 'delta_force_city_collect_ok',
              cmd_id: cmdId,
              city: String(liveOut.cidade || '').slice(0, 80),
              link_recovered: !!liveOut.link_recovered
            }
          });
          results[i] = {
            id: cmdId,
            type: 'delta_force_city_collect',
            ok: true,
            details: liveOut,
            error: null
          };
          continue;
        }

        // Fallback cookies-only só se já temos (ou recuperamos) link marketplace.
        const fallbackLink = String(
          (liveOut && liveOut.item_link) || item_link || ''
        ).trim();
        if (fallbackLink && /marketplace\/item\//i.test(fallbackLink)) {
          cmd.payload = {
            ...(p && typeof p === 'object' ? p : {}),
            account_login: nome,
            thread_key,
            item_link: fallbackLink,
            ticket_id,
            timeoutMs: Math.max(12_000, Number(p.timeoutMs || 20_000) || 20_000),
            attempts: Math.max(1, Math.min(5, Number(p.attempts || 3) || 3)),
          };
          __forensicEdgeEmit({
            account_login: nome,
            thread_key,
            flow_stage: 'reverse_command_bus',
            details: {
              stage: 'delta_force_city_collect_cookies_fallback',
              cmd_id: cmdId,
              live_error: String((liveOut && liveOut.error) || '').slice(0, 120) || null,
              link_from_live: !!(liveOut && liveOut.item_link)
            }
          });
          normal.push(cmd);
          normalIdx.push(i);
          continue;
        }

        __forensicEdgeEmit({
          account_login: nome,
          thread_key,
          flow_stage: 'reverse_command_bus',
          details: {
            stage: 'delta_force_city_collect_failed',
            cmd_id: cmdId,
            error: String((liveOut && liveOut.error) || 'force_collect_failed').slice(0, 160)
          }
        });
        results[i] = {
          id: cmdId,
          type: 'delta_force_city_collect',
          ok: false,
          error: String((liveOut && liveOut.error) || 'force_collect_failed').slice(0, 220),
          details: liveOut || null
        };
        continue;
      }

      if (t === 'delta_reply_outbox_repair') {
        try {
          __edgeEnsureDeltaReplyOutboxDirsSync();
          let fileSize = 0;
          try {
            if (fs.existsSync(EDGE_DELTA_REPLY_OUTBOX_PATH)) {
              fileSize = Number(fs.statSync(EDGE_DELTA_REPLY_OUTBOX_PATH).size || 0) || 0;
            }
          } catch {}
          const before = __edgeReadDeltaReplyCursorSync();
          const data = (cmd && cmd.data && typeof cmd.data === 'object') ? cmd.data : {};
          const truncate = !!(cmd.truncate === true || data.truncate === true);
          const forceZero = !!(cmd && (cmd.force_zero === true || data.force_zero === true));
          const seekTail = !truncate && !forceZero && (
            cmd.seek_tail === true
            || data.seek_tail === true
            || fileSize > (8 * 1024 * 1024)
          );
          const keepBytes = Number(cmd.keep_bytes || data.keep_bytes || (2 * 1024 * 1024)) || (2 * 1024 * 1024);
          let clamped;
          if (truncate || fileSize > (64 * 1024 * 1024)) {
            // >64MB ou pedido explícito: arquiva e zera. CT redispara o pendente.
            const tr = __edgeTruncateDeltaReplyOutboxSync({
              reason: truncate ? 'repair_truncate' : 'repair_auto_truncate_huge'
            });
            clamped = {
              offset: 0,
              clamped: true,
              fileSize: Number(tr && tr.old_size || fileSize) || fileSize,
              mode: 'truncate',
              bak_path: tr && tr.bak_path
            };
            fileSize = Number(tr && tr.old_size || fileSize) || fileSize;
          } else if (forceZero) {
            __edgeWriteDeltaReplyCursorSync(0);
            clamped = { offset: 0, clamped: true, fileSize, mode: 'force_zero' };
          } else if (seekTail) {
            clamped = __edgeSeekDeltaReplyCursorToTailSync(fileSize, { keepBytes });
          } else {
            clamped = __edgeClampDeltaReplyCursorToFileSizeSync(fileSize);
          }
          __edgeResetDeltaReplyPumpLocksSync();
          __edgeKickDeltaReplyPump();
          results[i] = {
            id: cmd && cmd.id ? String(cmd.id) : null,
            type: 'delta_reply_outbox_repair',
            ok: true,
            before_offset: Number(before && before.offset || 0) || 0,
            after_offset: Number(clamped && clamped.offset || 0) || 0,
            file_size: fileSize,
            mode: String((clamped && clamped.mode) || 'clamp'),
            bak_path: (clamped && clamped.bak_path) || null,
            clamped: true,
            pump_kicked: true
          };
        } catch (e) {
          results[i] = {
            id: cmd && cmd.id ? String(cmd.id) : null,
            type: 'delta_reply_outbox_repair',
            ok: false,
            error: e && e.message ? String(e.message) : String(e)
          };
        }
        continue;
      }

      if (t === 'fetch_forensic_logs') {
        try {
          const p = (cmd && cmd.payload && typeof cmd.payload === 'object') ? cmd.payload : {};
          const linhasDesejadas = Math.min(Math.max(Number(p.linhas || 200) || 200, 20), 2000);
          const tipo = String(p.tipo || 'all').trim().toLowerCase();
          const maxBytes = Math.max(8 * 1024, Math.min(2 * 1024 * 1024, Number(p.maxBytes || 512 * 1024) || (512 * 1024)));
          const logPath = getActiveForensicLogPath();

          const tail = __tailTextFileLines(logPath, { maxLines: linhasDesejadas, maxBytes });
          if (!tail || tail.ok !== true) {
            results[i] = {
              id: cmd && cmd.id ? String(cmd.id) : null,
              type: 'fetch_forensic_logs',
              ok: false,
              error: tail && tail.error ? String(tail.error) : 'tail_failed',
              meta: { path: logPath }
            };
            continue;
          }

          const linhasTexto = Array.isArray(tail.lines) ? tail.lines : [];
          const linhasFiltradas = (tipo === 'delta_only')
            ? linhasTexto.filter((l) => /\[DELTA\]/i.test(String(l || '')) || /"tag"\s*:\s*"DELTA/i.test(String(l || '')))
            : linhasTexto;

          results[i] = {
            id: cmd && cmd.id ? String(cmd.id) : null,
            type: 'fetch_forensic_logs',
            ok: true,
            lines: linhasFiltradas,
            meta: {
              path: logPath,
              linhas: linhasFiltradas.length,
              fileSize: tail.fileSize || null,
              bytesRead: tail.bytesRead || null,
              tipo
            }
          };
        } catch (e) {
          results[i] = {
            id: cmd && cmd.id ? String(cmd.id) : null,
            type: 'fetch_forensic_logs',
            ok: false,
            error: (e && e.message) ? String(e.message) : String(e)
          };
        }
        continue;
      }

      if (t === 'olhos_deus') {
        try {
          const p = (cmd && cmd.payload && typeof cmd.payload === 'object') ? cmd.payload : {};
          const windowMin = Math.max(5, Math.min(24 * 60, Number(p.windowMin || 60) || 60));
          const nome = String(p.nome || p.account || p.account_login || '').trim();
          const diag = require('./scripts/diag_olhos_deus.js');
          const report = diag.buildOlhosDeusReport({ windowMin, nome, writeTxt: true });
          results[i] = {
            id: cmd && cmd.id ? String(cmd.id) : null,
            type: 'olhos_deus',
            ok: true,
            report
          };
        } catch (e) {
          results[i] = {
            id: cmd && cmd.id ? String(cmd.id) : null,
            type: 'olhos_deus',
            ok: false,
            error: (e && e.message) ? String(e.message) : String(e)
          };
        }
        continue;
      }

      if (t === 'windows_forensic_deep') {
        try {
          const p = (cmd && cmd.payload && typeof cmd.payload === 'object') ? cmd.payload : {};
          const deepMod = require('./scripts/windowsForensicDeep.js');
          const deep = await deepMod.collect({
            hours: p.hours || p.windowHours || 24,
            maxEvents: p.maxEvents || 120,
            reason: p.reason || 'command_bus',
            timeoutMs: p.timeoutMs || 90000
          });
          results[i] = {
            id: cmd && cmd.id ? String(cmd.id) : null,
            type: 'windows_forensic_deep',
            ok: !!(deep && deep.ok),
            error: deep && deep.error ? String(deep.error) : null,
            summary: deep && deep.summary ? deep.summary : null
          };
        } catch (e) {
          results[i] = {
            id: cmd && cmd.id ? String(cmd.id) : null,
            type: 'windows_forensic_deep',
            ok: false,
            error: (e && e.message) ? String(e.message) : String(e)
          };
        }
        continue;
      }

      if (t === 'forensic_sentinel') {
        try {
          const p = (cmd && cmd.payload && typeof cmd.payload === 'object') ? cmd.payload : {};
          const sentinel = require('./scripts/forensicSentinel.js');
          const detail = await sentinel.run(p.action || 'status', {
            timeoutMs: p.timeoutMs || 45000
          });
          results[i] = {
            id: cmd && cmd.id ? String(cmd.id) : null,
            type: 'forensic_sentinel',
            ok: !!(detail && detail.ok),
            error: detail && detail.error ? String(detail.error) : null,
            detail: detail || null
          };
        } catch (e) {
          results[i] = {
            id: cmd && cmd.id ? String(cmd.id) : null,
            type: 'forensic_sentinel',
            ok: false,
            error: (e && e.message) ? String(e.message) : String(e)
          };
        }
        continue;
      }

      if (t === 'windows_events') {
        try {
          const p = (cmd && cmd.payload && typeof cmd.payload === 'object') ? cmd.payload : {};
          const hours = Math.max(1, Math.min(72, Number(p.hours || p.windowHours || 24) || 24));
          const maxEvents = Math.max(10, Math.min(120, Number(p.maxEvents || 80) || 80));
          const winMod = require('./scripts/windowsEventsForensic.js');
          const report = await winMod.buildWindowsForensicReport({ hours, maxEvents, timeoutMs: 28000 });
          results[i] = {
            id: cmd && cmd.id ? String(cmd.id) : null,
            type: 'windows_events',
            ok: !!(report && report.ok),
            report
          };
        } catch (e) {
          results[i] = {
            id: cmd && cmd.id ? String(cmd.id) : null,
            type: 'windows_events',
            ok: false,
            error: (e && e.message) ? String(e.message) : String(e)
          };
        }
        continue;
      }

      if (t === 'execute_deep_cleanup') {
        let bytesLiberados = 0;
        const alvosLixo = [
          'dados/server_event_bridge.log',
          'dados/logger.log',
          'dados/issues_fallback.log',
          'dados/gate_b_cloudflared.log'
        ];
        let arquivosZerados = 0;
        let stepLogsDeletados = 0;
        let erros = 0;
        const deletedStepLogs = [];

        // 1) Zera logs globais (sem deletar arquivo)
        for (const relativo of alvosLixo) {
          const p = path.join(__dirname, relativo);
          if (!fs.existsSync(p)) continue;
          try {
            const st = fs.statSync(p);
            bytesLiberados += Number(st && st.size || 0) || 0;
            fs.writeFileSync(p, '', 'utf8');
            arquivosZerados++;
          } catch {
            erros++;
          }
        }

        // 2) Remove apenas *-step.log >24h em dados/perfis/*/
        try {
          const perfisDir = path.join(__dirname, 'dados', 'perfis');
          if (fs.existsSync(perfisDir)) {
            const cutoff = Date.now() - (24 * 60 * 60 * 1000);
            const perfis = fs.readdirSync(perfisDir, { withFileTypes: true });
            for (const ent of perfis) {
              try {
                if (!ent || !ent.isDirectory || !ent.isDirectory()) continue;
                const sub = path.join(perfisDir, ent.name);
                const files = fs.readdirSync(sub, { withFileTypes: true });
                for (const f of files) {
                  try {
                    if (!f || !f.isFile || !f.isFile()) continue;
                    const name = String(f.name || '');
                    if (!name.toLowerCase().endsWith('-step.log')) continue;
                    const fp = path.join(sub, name);
                    const st = fs.statSync(fp);
                    const m = Number(st && st.mtimeMs || 0) || 0;
                    if (m > 0 && m < cutoff) {
                      bytesLiberados += Number(st && st.size || 0) || 0;
                      fs.unlinkSync(fp);
                      stepLogsDeletados++;
                      if (deletedStepLogs.length < 30) deletedStepLogs.push(path.join('dados', 'perfis', ent.name, name));
                    }
                  } catch {
                    erros++;
                  }
                }
              } catch {
                erros++;
              }
            }
          }
        } catch {
          erros++;
        }

        try {
          forensicLog('INFRA_CLEANUP', 'execute_deep_cleanup', {
            mb_liberados: (bytesLiberados / (1024 * 1024)),
            arquivosZerados,
            stepLogsDeletados,
            erros
          });
        } catch {}

        results[i] = {
          id: cmd && cmd.id ? String(cmd.id) : null,
          type: 'execute_deep_cleanup',
          ok: true,
          meta: {
            mb_liberados: (bytesLiberados / (1024 * 1024)).toFixed(2),
            bytesLiberados,
            arquivosZerados,
            stepLogsDeletados,
            deletedStepLogs,
            erros
          }
        };
        if (typeof global.gc === 'function') global.gc();
        continue;
      }

      if (t === 'anuncio_coleta') {
        const p = (cmd.payload && typeof cmd.payload === 'object')
          ? cmd.payload
          : ((cmd.data && typeof cmd.data === 'object') ? cmd.data : {});
        const coletaId = String(p.coletaId || cmd.id || '').trim();
        const conta = String(p.conta || '').trim();
        const url = String(p.url || '').trim();
        const cmdId = String(cmd && cmd.id ? cmd.id : coletaId).trim() || null;
        if (!coletaId || !conta || !url) {
          results[i] = { id: cmdId, type: 'anuncio_coleta', ok: false, error: 'campos' };
          continue;
        }
        let live = null;
        if (clusterClient && typeof clusterClient.sendWorkerCommand === 'function') {
          try {
            live = await clusterClient.sendWorkerCommand('anuncio-coleta-task', {
              coletaId,
              conta,
              url,
              nome: conta
            }, { timeoutMs: 8000 });
          } catch (e) {
            live = { ok: false, error: (e && e.message) ? String(e.message) : 'ipc' };
          }
        } else {
          live = { ok: false, error: 'cluster_unavailable' };
        }
        const accepted = !!(live && live.ok === true && live.accepted === true);
        results[i] = {
          id: cmdId,
          type: 'anuncio_coleta',
          ok: accepted,
          accepted,
          error: accepted ? null : String((live && live.error) || 'recusado')
        };
        continue;
      }

      // fetch_logs: ACK imediato. Leitura/ingest no porteiro (PID separado).
      // O pai NÃO espera o filho — o CT já polla /api/logs/ingest por requestId.
      if (t === 'fetch_logs' || t === 'fetch_logs_query') {
        const accepted = logPorter.enqueueLogJob(t, cmd);
        const cmdId = String(cmd && cmd.id ? cmd.id : '').trim() || null;
        const requestId = String((cmd.payload && cmd.payload.requestId) || '').trim() || null;
        results[i] = {
          id: cmdId,
          type: t,
          ok: !!(accepted && accepted.ok),
          accepted: !!(accepted && accepted.accepted),
          queued: !!(accepted && accepted.queued),
          status: (accepted && accepted.ok) ? 'queued_to_porter' : 'porter_reject',
          requestId,
          error: (accepted && accepted.ok) ? null : String((accepted && accepted.error) || 'porter_enqueue_failed'),
          details: accepted || null
        };
        continue;
      }

      // Contrato estoque: stock_provision = ACK de recebimento imediato.
      // Persistência durável + cadastro em background (não espera configure/login).
      if (t === 'stock_provision') {
        if (!cmd.payload && cmd.data && typeof cmd.data === 'object') cmd.payload = cmd.data;
        const accepted = __edgeAcceptStockProvisionToDiskSync(cmd);
        const cmdId = String((accepted && accepted.cmdId) || (cmd && cmd.id) || '').trim() || null;
        if (!(accepted && accepted.ok)) {
          results[i] = {
            id: cmdId,
            type: 'stock_provision',
            ok: false,
            error: String((accepted && accepted.error) || 'stock_provision_accept_failed'),
            details: null
          };
          try { __edgeKickStockProvisionPump(); } catch {}
          continue;
        }
        __edgeKickStockProvisionPump();
        const stockAccountIds = Array.isArray(accepted.stockAccountIds) ? accepted.stockAccountIds : [];
        const alreadyInflight = !!accepted.alreadyInflight;
        results[i] = {
          id: cmdId,
          type: 'stock_provision',
          ok: true,
          status: alreadyInflight ? 'already_inflight_owned' : 'received_by_edge',
          deliveryAccepted: true,
          alreadyInflight,
          details: {
            deliveryAccepted: true,
            alreadyInflight,
            stage: alreadyInflight ? 'already_inflight_owned' : 'received_by_edge',
            batchId: accepted.batchId || null,
            duplicate: !!accepted.duplicate,
            otherCmdId: accepted.otherCmdId || null,
            results: stockAccountIds.map((sid) => ({
              stockAccountId: sid,
              ok: true,
              deliveryAccepted: true,
              alreadyInflight,
              stage: alreadyInflight ? 'already_inflight_owned' : 'received_by_edge',
              profileName: null
            }))
          }
        };
        continue;
      }

      normal.push(cmd);
      normalIdx.push(i);
    }

    const out = normal.length ? await applyInfraCommands(normal) : { ok: true, results: [] };
    const outResults = (out && Array.isArray(out.results)) ? out.results : [];
    for (let j = 0; j < normalIdx.length; j++) {
      results[normalIdx[j]] = outResults[j] || { ok: false, error: 'missing_result' };
    }

    const okAll = results.every((r) => r && r.ok === true);
    return res.status(200).json({
      ok: okAll,
      executedAt: Date.now(),
      results
    });
  } catch (e) {
    return res.status(500).json({ ok: false, error: (e && e.message) ? String(e.message) : String(e) });
  }
});

// ===================== Infra Debug Bundle (forense via endpoint) =====================
// Objetivo: permitir coleta remota pós-teste SEM operador executar comandos.
// Protegido por x-infra-secret (app.use('/api/infra', __infraAuth)).

function __asPosInt(v, def, { min = 0, max = 10_000 } = {}) {
  try {
    const n = Number(v);
    if (!Number.isFinite(n)) return def;
    const i = Math.floor(n);
    if (i < min) return min;
    if (i > max) return max;
    return i;
  } catch {
    return def;
  }
}

function __redactText(s) {
  try {
    let out = String(s == null ? '' : s);
    // tokens/secrets genéricos
    out = out.replace(/(x-infra-secret"\s*:\s*")[^"]+(")/gi, '$1[REDACTED]$2');
    out = out.replace(/(infraSecret"\s*:\s*")[^"]+(")/gi, '$1[REDACTED]$2');
    out = out.replace(/(logIngestSecret"\s*:\s*")[^"]+(")/gi, '$1[REDACTED]$2');
    // cookies comuns
    out = out.replace(/c_user=\d+/gi, 'c_user=[REDACTED]');
    out = out.replace(/xs=[^;\\s]+/gi, 'xs=[REDACTED]');
    // senha em JSON (best-effort)
    out = out.replace(/("password"\s*:\s*")[^"]*(")/gi, '$1[REDACTED]$2');
    return out;
  } catch {
    return '';
  }
}

function __tailTextFileLines(p, { maxLines = 200, maxBytes = 256 * 1024 } = {}) {
  const lines = [];
  try {
    if (!p || !fs.existsSync(p)) return { ok: true, missing: true, path: String(p || ''), lines: [] };
    const stat = fs.statSync(p);
    const size = Number(stat.size || 0) || 0;
    if (size <= 0) return { ok: true, empty: true, path: String(p), lines: [] };
    const toRead = Math.max(1, Math.min(size, Math.max(8 * 1024, Number(maxBytes || 0) || 0)));
    const fd = fs.openSync(p, 'r');
    try {
      const buf = Buffer.allocUnsafe(toRead);
      const start = Math.max(0, size - toRead);
      fs.readSync(fd, buf, 0, toRead, start);
      const txt = buf.toString('utf8');
      const parts = txt.split(/\r?\n/).filter(Boolean);
      const tail = parts.slice(Math.max(0, parts.length - Math.max(1, Number(maxLines || 0) || 1)));
      for (const l of tail) lines.push(__redactText(l));
    } finally {
      try { fs.closeSync(fd); } catch {}
    }
    return { ok: true, path: String(p), bytesRead: toRead, fileSize: size, lines };
  } catch (e) {
    return { ok: false, path: String(p || ''), error: (e && e.message) ? String(e.message) : String(e), lines };
  }
}

function __readDesiredSummary() {
  try {
    const desiredPath = path.join(__dirname, 'dados', 'desired.json');
    const d = __readJsonFileSafe(desiredPath) || {};
    const eng =
      (d && d._autoMode && d._autoMode.engine) ||
      (d && d.autoMode && d.autoMode.engine) ||
      (d && d.engine) || '';
    return {
      ok: true,
      engine: String(eng || '').trim().toLowerCase() || null,
      openAll: d && d._openAll ? d._openAll : null,
      autoOpen: d && d._autoOpen ? d._autoOpen : null,
      perfisCount: d && d.perfis ? Object.keys(d.perfis || {}).length : 0,
    };
  } catch (e) {
    return { ok: false, error: (e && e.message) ? String(e.message) : String(e) };
  }
}

function __readIssuesTailForProfile(nome, { maxItems = 50 } = {}) {
  try {
    const n = String(nome || '').trim();
    if (!n) return { ok: true, skipped: true, reason: 'missing_nome', items: [] };
    const p = path.join(__dirname, 'dados', 'perfis', n, 'issues.json');
    const j = __readJsonFileSafe(p);
    if (!j) return { ok: true, missing: true, path: p, items: [] };
    const arr = Array.isArray(j) ? j : (Array.isArray(j.issues) ? j.issues : []);
    const tail = arr.slice(Math.max(0, arr.length - Math.max(1, Number(maxItems || 0) || 1)));
    const items = tail.map((it) => {
      try {
        const o = (it && typeof it === 'object') ? it : { value: it };
        const msg = o.message ? __redactText(o.message) : (o.msg ? __redactText(o.msg) : null);
        return {
          ts: o.ts || null,
          type: o.type || null,
          message: msg,
        };
      } catch {
        return { value: __redactText(String(it || '')) };
      }
    });
    return { ok: true, path: p, total: arr.length, items };
  } catch (e) {
    return { ok: false, error: (e && e.message) ? String(e.message) : String(e), items: [] };
  }
}

app.post('/api/infra/debug-bundle', async (req, res) => {
  try {
    const payload = (req && req.body && typeof req.body === 'object') ? req.body : {};
    const requestedHostId = payload.hostId ? String(payload.hostId || '').trim() : '';
    const hostId = __readOrCreateServerEventHostId();
    if (requestedHostId && requestedHostId !== hostId) {
      return res.status(404).json({ ok: false, error: 'hostid_mismatch', hostId });
    }

    const nome = payload.nome ? String(payload.nome || '').trim() : '';
    const lines = __asPosInt(payload.tailLines, 220, { min: 50, max: 2000 });
    const issuesN = __asPosInt(payload.issuesItems, 60, { min: 10, max: 400 });

    const out = {
      ok: true,
      collectedAt: Date.now(),
      hostId,
      pid: process.pid,
      cwd: process.cwd(),
      node: process.version,
      nome: nome || null,
      desired: __readDesiredSummary(),
      status: __readJsonFileSafe(path.join(__dirname, 'dados', 'status.json')),
      provisionAuditTail: __tailTextFileLines(path.join(__dirname, 'dados', 'provision_audit.jsonl'), { maxLines: lines, maxBytes: 512 * 1024 }),
      workerStdHints: {
        expect: [
          '[DELTA_BYPASS]',
          '[DELTA_HEALTH_BYPASS]',
          '[DELTA][NETWORK]',
          '[DELTA][QUEUE]',
          '[DELTA][CITY]',
          '[DELTA][TYPING]',
          '[DELTA][INGEST]',
          '[DELTA][SUCCESS]'
        ]
      },
      issuesTail: __readIssuesTailForProfile(nome, { maxItems: issuesN }),
    };

    // Sanitize top-level status if present
    try {
      if (out.status) {
        const raw = __redactText(JSON.stringify(out.status));
        out.statusRedactedPreview = raw.slice(0, 2000);
      }
    } catch {}

    return res.status(200).json(out);
  } catch (e) {
    return res.status(500).json({ ok: false, error: (e && e.message) ? String(e.message) : String(e) });
  }
});

app.post('/api/infra/server-event-log', (req, res) => {
  try {
    const payload = (req && req.body && typeof req.body === 'object') ? req.body : {};
    const lines = __asPosInt(payload.tailLines, 220, { min: 20, max: 4000 });
    const tail = __tailTextFileLines(__serverEventLogPath(), { maxLines: lines, maxBytes: 512 * 1024 });
    return res.status(200).json({
      ok: true,
      collectedAt: Date.now(),
      hostId: __readOrCreateServerEventHostId(),
      bridgeState: {
        lastHash: __serverEventLastHash || null,
        lastSentAt: __serverEventLastSentAt || null,
        lastDeltaSentAt: __serverEventLastDeltaSentAt || null,
        pendingHash: __serverEventPendingHash || null,
        pendingTicks: Number(__serverEventPendingTicks || 0) || 0,
        checkIntervalMs: SERVER_EVENT_CHECK_INTERVAL_MS,
        heartbeatMs: SERVER_EVENT_HEARTBEAT_MS,
        deltaMinIntervalMs: SERVER_EVENT_DELTA_MIN_INTERVAL_MS,
        changeConfirmTicks: SERVER_EVENT_CHANGE_CONFIRM_TICKS
      },
      tail
    });
  } catch (e) {
    return res.status(500).json({ ok: false, error: (e && e.message) ? String(e.message) : String(e) });
  }
});
// ===================== Fim Infra Debug Bundle =====================
// ===================== Fim Infra Auth =====================

// ===================== Server Event Bridge (delta + heartbeat) =====================
const SERVER_EVENT_CHECK_INTERVAL_MS = Math.max(2000, Number(process.env.SERVER_EVENT_CHECK_INTERVAL_MS || 5000) || 5000);
// Heartbeat sempre menor que o grace online do CT (130s): 60–90s,
// mesmo se houver configuração antiga excessiva no ambiente.
const SERVER_EVENT_HEARTBEAT_MS = Math.min(
  90000,
  Math.max(60000, Number(process.env.SERVER_EVENT_HEARTBEAT_MS || 60000) || 60000)
);
const SERVER_EVENT_DELTA_MIN_INTERVAL_MS = Math.max(5000, Number(process.env.SERVER_EVENT_DELTA_MIN_INTERVAL_MS || 30000) || 30000);
const SERVER_EVENT_CHANGE_CONFIRM_TICKS = Math.max(1, Number(process.env.SERVER_EVENT_CHANGE_CONFIRM_TICKS || 2) || 2);
// Lote D2: status cheio (stockAccountId) no mesmo relógio do espelho de config (30s).
const SERVER_EVENT_FULL_STATUS_MS = Math.max(
  5000,
  Number(process.env.SERVER_EVENT_FULL_STATUS_MS || 30000) || 30000
);
// Bridge de presença/evento:
// - default ON para servidor novo ficar visível no CT sem ajuste manual.
// - escape hatch: SERVER_EVENT_BRIDGE_ENABLED=0 para desligar explicitamente.
const SERVER_EVENT_BRIDGE_ENABLED = String(process.env.SERVER_EVENT_BRIDGE_ENABLED || '1').trim() !== '0';
let __serverEventBridgeTimer = null;
let __serverEventBridgeInFlight = false;
let __serverEventLastHash = '';
let __serverEventLastSentAt = 0;
let __serverEventLastFullStatusAt = 0;
let __serverEventLastDeltaSentAt = 0;
let __serverEventLastQuick = null;
let __serverEventLastIdentitySig = '';
let __serverEventPendingHash = '';
let __serverEventPendingTicks = 0;
let __serverEventBridgeStartedAt = 0;
let __serverEventBridgeGen = 0;
let __serverEventBridgeHungLogged = false;
const SERVER_EVENT_TICK_MAX_MS = Math.max(8000, Number(process.env.SERVER_EVENT_TICK_MAX_MS || 12000) || 12000);
// Await preso com o loop vivo. Nao solta no POST lento de 15s.
// Stall sincrono nem chega aqui: o timer nao dispara enquanto a thread nao volta.
const SERVER_EVENT_AWAIT_RELEASE_MS = 150000;

function __serverEventHostIdPath() {
  return path.join(__dirname, 'dados', '.telemetry_hostid');
}

function __serverEventLogPath() {
  return path.join(__dirname, 'dados', 'server_event_bridge.log');
}

function __appendServerEventBridgeLog(event, extra = {}) {
  try {
    const p = __serverEventLogPath();
    try { fs.mkdirSync(path.dirname(p), { recursive: true }); } catch {}
    fs.appendFileSync(p, JSON.stringify({
      ts: Date.now(),
      event: String(event || '').trim() || 'bridge_event',
      ...((extra && typeof extra === 'object') ? extra : {})
    }) + '\n', 'utf8');
  } catch {}
}

function __readOrCreateServerEventHostId() {
  const p = __serverEventHostIdPath();
  try {
    if (fs.existsSync(p)) {
      const v = String(fs.readFileSync(p, 'utf8') || '').trim();
      if (v) return v;
    }
  } catch {}
  try {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const id = (crypto && typeof crypto.randomUUID === 'function')
      ? crypto.randomUUID()
      : crypto.randomBytes(16).toString('hex');
    fs.writeFileSync(p, String(id) + '\n', 'utf8');
    return String(id);
  } catch {
    try { return crypto.randomBytes(16).toString('hex'); } catch { return String(Date.now()); }
  }
}

const {
  classifyAccountKind: __classifyAccountState,
  buildServerCardAggs: __buildServerCardAggs
} = require('./scripts/serverCardAgg');
const __fotosMod = (() => { try { return require('./scripts/fotos.js'); } catch { return null; } })();
const __serverConfigCtPush = (() => { try { return require('./scripts/serverConfigCtPush.js'); } catch { return null; } })();

function __buildServerEventTelemetry(status) {
  const perfis = Array.isArray(status && status.perfis) ? status.perfis : [];
  const robes = (status && status.robes && typeof status.robes === 'object') ? status.robes : {};
  const sys = (status && status.sys && typeof status.sys === 'object') ? status.sys : {};

  // Fábrica única (= CT fbAccountState + anti-redundância human_invoked).
  const { accountsAgg, flagsAgg } = __buildServerCardAggs(status);

  const fotosInv = (() => {
    try {
      if (__fotosMod && typeof __fotosMod.countFotosInventory === 'function') {
        return __fotosMod.countFotosInventory();
      }
    } catch {}
    return { dir: '', root: 0, p: 0, m: 0, g: 0, total: 0 };
  })();
  const fotosCount = Number(fotosInv && fotosInv.total || 0) || 0;

  const quick = {
    perfisCount: perfis.length,
    activeCount: perfis.filter((p) => p && p.active).length,
    workingCount: perfis.filter((p) => p && p.trabalhando).length,
    activity: require('./scripts/independentOpening').summary(perfis),
    sourceTs: Number(status && status.ts) || Date.now(),
    source: 'api_status',
    fotosCount,
    fotos: {
      dir: String(fotosInv && fotosInv.dir || ''),
      root: Number(fotosInv && fotosInv.root || 0) || 0,
      p: Number(fotosInv && fotosInv.p || 0) || 0,
      m: Number(fotosInv && fotosInv.m || 0) || 0,
      g: Number(fotosInv && fotosInv.g || 0) || 0,
      total: fotosCount
    },
    sys: {
      freeMB: Number(sys.freeMB || 0) || 0,
      totalMB: Number(sys.totalMB || 0) || 0,
      cpuApprox: Number(sys.cpuApprox || 0) || 0
    },
    stockProvisionOutbox: __edgeListStockProvisionOutboxSync()
  };

  // Assinatura estável: não inclui métricas voláteis (cpu/ram) para evitar ruído.
  const perfisStable = perfis.map((p) => {
    const nome = String(p && p.nome || '').trim();
    const stateKind = __classifyAccountState(p, nome ? robes[nome] : null);
    return {
      n: nome,
      st: stateKind,
      a: !!(p && p.active),
      w: !!(p && p.trabalhando),
      b: !!(p && p.banned),
      hc: !!(p && p.humanControl),
      hh: !!(p && p.humanHold),
      sid: Number(p && (p.stockAccountId || p.stock_account_id) || 0) || 0,
      mp: !!(p && p.messengerPin),
      pb: !!(p && p.problem),
      vo: (p && p.virtusOnline === false) ? 0 : 1
    };
  }).sort((x, y) => String(x.n || '').localeCompare(String(y.n || '')));

  const ob = (quick && quick.stockProvisionOutbox) || {};
  const signature = {
    perfis: perfisStable,
    accountsAgg,
    flagsAgg,
    stockProvisionOutbox: {
      pendingCount: Number(ob.pendingCount || 0) || 0,
      pendingAccountIds: Array.isArray(ob.pendingAccountIds) ? ob.pendingAccountIds.slice(0, 80) : [],
      pumpInFlight: !!ob.pumpInFlight,
      lastFinishedAt: (() => {
        const fin = Array.isArray(ob.lastFinished) ? ob.lastFinished : [];
        const last = fin.length ? fin[fin.length - 1] : null;
        return Number(last && last.finishedAt || 0) || 0;
      })()
    },
    // Mudança false→true força snapshot completo quando Gate B/tunnel fica pronto.
    gateBReady: !!(
      status &&
      status.gateB &&
      status.gateB.bundle &&
      status.gateB.bundle.present === true &&
      status.gateB.bundle.hasTunnelToken === true &&
      status.gateB.runtime &&
      status.gateB.runtime.cloudflared &&
      status.gateB.runtime.cloudflared.started === true
    )
  };

  const stateHash = crypto.createHash('sha1').update(JSON.stringify(signature)).digest('hex');
  return { accountsAgg, flagsAgg, quick, stateHash };
}

function __serverEventIdentitySig(status) {
  const perfis = Array.isArray(status && status.perfis) ? status.perfis : [];
  return perfis
    .map((p) => {
      const n = String(p && p.nome || '').trim();
      const hc = p && p.humanControl === true ? 1 : 0;
      const hh = p && p.humanHold === true ? 1 : 0;
      const sid = Number(p && (p.stockAccountId || p.stock_account_id) || 0) || 0;
      return `${n}:${hc}:${hh}:${sid}`;
    })
    .sort()
    .join('|');
}

function __readFreshStatusJson(maxAgeMs) {
  try {
    const p = path.join(__dirname, 'dados', 'status.json');
    const st = fs.statSync(p);
    const age = Date.now() - Number(st.mtimeMs || 0);
    if (!(Number.isFinite(age) && age >= 0 && age <= Math.max(1000, Number(maxAgeMs || 8000) || 8000))) return null;
    const json = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (!json || typeof json !== 'object') return null;
    if (!Array.isArray(json.perfis)) return null;
    // Servidor novo, sem conta: perfis [] é status válido. Sem isso o CT
    // só vê heartbeat, o card fica no snapshot do túnel e o estoque diz sem pulso.
    if (json.perfis.length === 0) return json;
    return json;
  } catch {
    return null;
  }
}

async function __readLocalStatusForEventBridge() {
  // Jornal do dashboard. Nunca GET /api/status — compete no event loop e aborta em 8s.
  const fresh = __readFreshStatusJson(60000);
  if (fresh) return fresh;
  const recent = __readFreshStatusJson(24 * 60 * 60 * 1000);
  if (recent) return recent;
  return __confirmedEmptyFleetStatus();
}

// perfis.json existe e é []: o servidor não tem conta. Isso é status, não ausência de status.
// Arquivo ausente ou com conta não entra aqui — aí vale o jornal do worker.
function __confirmedEmptyFleetStatus() {
  const perfisPath = path.join(__dirname, 'dados', 'perfis.json');
  try {
    if (!fs.existsSync(perfisPath)) return null;
    const arr = JSON.parse(fs.readFileSync(perfisPath, 'utf8'));
    if (!Array.isArray(arr) || arr.length !== 0) return null;
  } catch {
    return null;
  }
  const totalMB = Math.round(os.totalmem() / (1024 * 1024));
  const freeMB = Math.round(os.freemem() / (1024 * 1024));
  return {
    perfis: [],
    robes: {},
    robeQueue: [],
    sys: {
      freeMB,
      totalMB,
      usedMB: (Number.isFinite(totalMB) && Number.isFinite(freeMB)) ? (totalMB - freeMB) : null,
      cores: (os.cpus() || []).length
    },
    ts: Date.now(),
    source: 'empty_fleet'
  };
}

function __resolveCtServerEventConfig() {
  try {
    const cfg = readCtConfig();
    const fromCfg = String((cfg && cfg.ctBaseUrl) || '').trim();
    const isLegacyNgrokUrl = (raw) => {
      const s = String(raw || '').trim().toLowerCase();
      return !!s && (s.includes('.ngrok.io') || s.includes('.ngrok-free.app') || s.includes('.ngrok.app'));
    };
    const allowNgrok = String(process.env.CT_ALLOW_NGROK_URL || '').trim() === '1';
    const cfgCtBaseUrl = (fromCfg && !(isLegacyNgrokUrl(fromCfg) && !allowNgrok)) ? fromCfg : '';
    const ctBaseUrlRaw = String(
      cfgCtBaseUrl ||
      process.env.CT_BASE_URL ||
      process.env.CT_URL ||
      'https://painel.convenientetecnologia.com'
    ).trim();
    const ctBaseUrlSanitized = ctBaseUrlRaw.replace(/\/+$/, '');
    const ctBaseUrl = /^https?:\/\/convenientetecnologia\.com\/?$/i.test(ctBaseUrlSanitized)
      ? 'https://painel.convenientetecnologia.com'
      : ctBaseUrlSanitized;
    const explicitEventUrl = String(
      process.env.CT_SERVER_EVENT_URL ||
      process.env.CONVENIENTE_CT_SERVER_EVENT_URL ||
      ''
    ).trim();
    const eventUrl = explicitEventUrl
      ? explicitEventUrl.replace(/\/+$/, '')
      : `${ctBaseUrl}/api/servers/event_secret`;
    const logSecret = String((cfg && cfg.logIngestSecret) || process.env.LOG_INGEST_SECRET || '').trim();
    // Fallback "primeiro mundo": usar também infra secret do bootstrap Gate B.
    const infraSecret = String(__resolveInfraSecret() || '').trim();
    if (!eventUrl) return null;
    return {
      ctBaseUrl,
      eventUrl,
      logSecret,
      infraSecret,
      authMode: logSecret ? 'log_secret' : (infraSecret ? 'infra_secret' : 'no_secret')
    };
  } catch {
    return null;
  }
}

function __buildServerEventBridgeCandidates(cfg) {
  const out = [];
  const seen = new Set();
  const pushUrl = (rawUrl, source = 'unknown') => {
    const s = String(rawUrl || '').trim().replace(/\/+$/, '');
    if (!s) return;
    if (seen.has(s)) return;
    seen.add(s);
    let ctBaseUrl = '';
    try {
      const u = new URL(s);
      ctBaseUrl = `${u.protocol}//${u.host}`;
    } catch {}
    out.push({
      eventUrl: s,
      ctBaseUrl,
      source: String(source || '').trim() || 'unknown'
    });
  };
  const pushBase = (rawBase, source = 'unknown') => {
    const baseRaw = String(rawBase || '').trim();
    if (!baseRaw) return;
    const mappedBase = /^https?:\/\/convenientetecnologia\.com\/?$/i.test(baseRaw)
      ? 'https://painel.convenientetecnologia.com'
      : baseRaw;
    pushUrl(`${mappedBase.replace(/\/+$/, '')}/api/servers/event_secret`, source);
  };

  if (cfg && cfg.eventUrl) pushUrl(cfg.eventUrl, 'configured_event_url');
  if (cfg && cfg.ctBaseUrl) pushBase(cfg.ctBaseUrl, 'configured_base');
  pushBase(process.env.CT_BASE_URL || process.env.CT_URL || '', 'env_base');
  pushBase('https://painel.convenientetecnologia.com', 'painel_default');
  pushBase('https://api.convenientetecnologia.com', 'api_default');
  return out;
}

async function __postServerEventToCt(payload) {
  const cfg = __resolveCtServerEventConfig();
  if (!cfg) return { ok: false, skipped: true, error: 'ct_config_incomplete' };
  const headers = {
    'Content-Type': 'application/json'
  };
  if (cfg.logSecret) headers['x-log-secret'] = cfg.logSecret;
  if (cfg.infraSecret) headers['x-infra-secret'] = cfg.infraSecret;

  const candidates = __buildServerEventBridgeCandidates(cfg);
  if (!candidates.length) {
    return { ok: false, skipped: true, error: 'event_url_missing' };
  }

  let lastFailure = {
    ok: false,
    status: null,
    ctBaseUrl: cfg.ctBaseUrl || null,
    eventUrl: cfg.eventUrl || null,
    error: 'event_post_unreachable'
  };
  let attempt = 0;

  for (const cand of candidates.slice(0, 5)) {
    attempt += 1;
    const controller = new AbortController();
    const to = setTimeout(() => controller.abort(), 15000);
    try {
      const res = await fetch(cand.eventUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload || {}),
        signal: controller.signal
      });
      if (res.ok) {
        const reply = await res.json().catch(() => null);
        let ctConfigApplied = false;
        let ctConfigError = null;
        try {
          if (reply && reply.ctConfig && typeof reply.ctConfig === 'object') {
            const applied = applyInboundCtConfig(reply.ctConfig);
            ctConfigApplied = applied.complete === true;
            if (!ctConfigApplied) {
              ctConfigError = applied.ok ? 'ct_config_incomplete' : String(applied.error || 'ct_config_not_applied');
            }
          }
        } catch (eWrite) {
          ctConfigError = String((eWrite && eWrite.message) || eWrite);
        }
        return {
          ok: true,
          status: res.status,
          ctBaseUrl: cand.ctBaseUrl || cfg.ctBaseUrl || null,
          eventUrl: cand.eventUrl,
          source: cand.source,
          attempt,
          ctConfigApplied,
          ctConfigError
        };
      }
      const body = await res.text().catch(() => '');
      const errPreview = String(body || '').slice(0, 180);
      lastFailure = {
        ok: false,
        status: res.status,
        ctBaseUrl: cand.ctBaseUrl || cfg.ctBaseUrl || null,
        eventUrl: cand.eventUrl,
        source: cand.source,
        attempt,
        error: `event_post_http_${res.status}:${errPreview}`
      };
    } catch (e) {
      lastFailure = {
        ok: false,
        status: null,
        ctBaseUrl: cand.ctBaseUrl || cfg.ctBaseUrl || null,
        eventUrl: cand.eventUrl,
        source: cand.source,
        attempt,
        error: (e && e.message) || String(e)
      };
    } finally {
      clearTimeout(to);
    }
  }
  return lastFailure;
}

async function __serverEventBridgeTick(reason) {
  const now0 = Date.now();
  if (__serverEventBridgeInFlight) {
    const hungMs = __serverEventBridgeStartedAt ? (now0 - __serverEventBridgeStartedAt) : 0;
    if (hungMs > SERVER_EVENT_TICK_MAX_MS && !__serverEventBridgeHungLogged) {
      __serverEventBridgeHungLogged = true;
      __appendServerEventBridgeLog('bridge_tick_watchdog_release', {
        hungMs,
        reason: String(reason || ''),
        held: hungMs < SERVER_EVENT_AWAIT_RELEASE_MS
      });
    }
    // Nao abre outro tick por cima do POST de 15s. So larga o lugar se o
    // await passou de 150s com o loop vivo. O finally do tick velho nao
    // apaga o tick novo (geracao).
    if (hungMs >= SERVER_EVENT_AWAIT_RELEASE_MS) {
      __serverEventBridgeGen += 1;
      __serverEventBridgeInFlight = false;
      __serverEventBridgeStartedAt = 0;
      __serverEventBridgeHungLogged = false;
    }
    return { ok: false, skipped: true, error: 'bridge_in_flight' };
  }
  const __bridgeGen = ++__serverEventBridgeGen;
  __serverEventBridgeHungLogged = false;
  __serverEventBridgeInFlight = true;
  __serverEventBridgeStartedAt = now0;
  try {
    // A ponte não deve competir agressivamente com o operador a cada segundo.
    // Só força refresh se o agregado estiver realmente envelhecido.
    try {
      const aggPath = path.join(__dirname, 'dados', 'status.json');
      let aggAge = Number.POSITIVE_INFINITY;
      try { aggAge = Date.now() - Number(fs.statSync(aggPath).mtimeMs || 0); } catch {}
      if (!(Number.isFinite(aggAge) && aggAge >= 0 && aggAge <= 15000)) {
        if (clusterClient && typeof clusterClient.sendWorkerCommand === 'function') {
          await Promise.race([
            Promise.resolve(clusterClient.sendWorkerCommand('get-status', {}, { timeoutMs: 4000, fresh: true }))
              .catch(() => null),
            new Promise((resolve) => setTimeout(() => resolve(null), 4000))
          ]);
        }
      }
    } catch {}
    const status = await __readLocalStatusForEventBridge();
    const statusHasHud = !!(status && Array.isArray(status.perfis));
    const hostId = __readOrCreateServerEventHostId();
    const telemetry = __buildServerEventTelemetry(status);
    const now = Date.now();
    const changed = !!(statusHasHud && telemetry.stateHash !== __serverEventLastHash);
    const heartbeatDue = !__serverEventLastSentAt || ((now - __serverEventLastSentAt) >= SERVER_EVENT_HEARTBEAT_MS);
    if (changed) {
      if (__serverEventPendingHash === telemetry.stateHash) {
        __serverEventPendingTicks = (Number(__serverEventPendingTicks || 0) || 0) + 1;
      } else {
        __serverEventPendingHash = telemetry.stateHash;
        __serverEventPendingTicks = 1;
      }
    } else {
      __serverEventPendingHash = '';
      __serverEventPendingTicks = 0;
    }
    const forceStatusEvent =
      reason === 'boot' ||
      reason === 'gate_b_ready' ||
      reason === 'ct_config_applied' ||
      reason === 'force_full_report';
    const prevQuick = (__serverEventLastQuick && typeof __serverEventLastQuick === 'object') ? __serverEventLastQuick : null;
    const countsChanged = !!(statusHasHud && prevQuick && telemetry.quick && (
      Number(prevQuick.activeCount || 0) !== Number(telemetry.quick.activeCount || 0) ||
      Number(prevQuick.workingCount || 0) !== Number(telemetry.quick.workingCount || 0) ||
      JSON.stringify(prevQuick.activity) !== JSON.stringify(telemetry.quick.activity) ||
      Number(prevQuick.perfisCount || 0) !== Number(telemetry.quick.perfisCount || 0)
    ));
    const identitySig = statusHasHud ? __serverEventIdentitySig(status) : __serverEventLastIdentitySig;
    const identityChanged = !!(statusHasHud && identitySig !== __serverEventLastIdentitySig);
    const deltaConfirmed = changed && (forceStatusEvent || countsChanged || identityChanged || __serverEventPendingTicks >= SERVER_EVENT_CHANGE_CONFIRM_TICKS);
    const deltaRateOk = !__serverEventLastDeltaSentAt || ((now - __serverEventLastDeltaSentAt) >= SERVER_EVENT_DELTA_MIN_INTERVAL_MS);
    const shouldSendDelta = forceStatusEvent || countsChanged || identityChanged || (deltaConfirmed && deltaRateOk);

    // Config Servidor → CT: boot/save/hash/force na hora; cadência 30s (Lote D2).
    const configPush = (() => {
      try {
        if (!__serverConfigCtPush || typeof __serverConfigCtPush.shouldPushConfig !== 'function') {
          return { need: false, reason: 'module_unavailable', hash: '' };
        }
        return __serverConfigCtPush.shouldPushConfig({ reason }) || { need: false, reason: 'no_decision', hash: '' };
      } catch {
        return { need: false, reason: 'push_eval_error', hash: '' };
      }
    })();
    const needConfigPush = !!(configPush && configPush.need);

    // Enquanto faltar endereco do CT, Textverified, Anti-Captcha
    // ou o proxy da Oxylabs, pede a configuracao em todo tick.
    let needsConfig = false;
    try {
      const cfgCt = readCtConfig();
      needsConfig =
        !String((cfgCt && cfgCt.ctBaseUrl) || '').trim() ||
        !String((cfgCt && cfgCt.textVerifiedApiKey) || '').trim() ||
        !String((cfgCt && cfgCt.textVerifiedApiUsername) || '').trim() ||
        !String((cfgCt && cfgCt.antiCaptchaApiKey) || '').trim() ||
        !String((cfgCt && cfgCt.oxylabsProxyUser) || '').trim() ||
        !String((cfgCt && cfgCt.oxylabsProxyPassword) || '');
    } catch {
      needsConfig = true;
    }

    const fullStatusDue = !__serverEventLastFullStatusAt || ((now - __serverEventLastFullStatusAt) >= SERVER_EVENT_FULL_STATUS_MS);
    const emptyFleet = !!(status && Array.isArray(status.perfis) && status.perfis.length === 0);
    const includeFullStatus = !!(
      (forceStatusEvent || fullStatusDue || needConfigPush || identityChanged || emptyFleet) &&
      (statusHasHud || emptyFleet)
    );

    if (!shouldSendDelta && !heartbeatDue && reason !== 'boot' && !needConfigPush && !needsConfig && !fullStatusDue) {
      __appendServerEventBridgeLog('bridge_skip_noop', {
        hostId,
        changed,
        pendingTicks: __serverEventPendingTicks,
        heartbeatDue: false,
        needConfigPush: false
      });
      return { ok: true, skipped: true, reason: 'noop' };
    }

    let serverConfigPayload = null;
    if (needConfigPush) {
      try {
        const mirror = (configPush && configPush.mirror)
          ? configPush.mirror
          : (__serverConfigCtPush.buildConfigMirror ? __serverConfigCtPush.buildConfigMirror() : null);
        serverConfigPayload = __serverConfigCtPush.attachPushedMeta
          ? __serverConfigCtPush.attachPushedMeta(mirror, {
            hash: configPush && configPush.hash,
            reason: configPush && configPush.reason
          })
          : mirror;
      } catch {
        serverConfigPayload = null;
      }
    }

    const eventType = shouldSendDelta
      ? 'server_delta'
      : (needConfigPush && !heartbeatDue ? 'server_config' : 'heartbeat');

    const payload = {
      hostId,
      hostname: String(os.hostname() || ''),
      sentAt: now,
      eventType,
      stateHash: telemetry.stateHash,
      needsConfig,
      // A resposta do CT traz o pacote completo. Sem comando manual.
      acceptCtConfigReply: true,
      ...(statusHasHud ? {
        quick: telemetry.quick,
        accountsAgg: telemetry.accountsAgg,
        flagsAgg: telemetry.flagsAgg
      } : {}),
      ...(includeFullStatus ? {
        status: Object.assign({}, status || {}, {
          stockProvisionOutbox: (telemetry.quick && telemetry.quick.stockProvisionOutbox) || null
        })
      } : {}),
      ...(serverConfigPayload ? { serverConfig: serverConfigPayload } : {})
    };
    const out = await __postServerEventToCt(payload);
    if (out && out.ok) {
      if (shouldSendDelta) {
        __serverEventLastHash = telemetry.stateHash;
        __serverEventLastDeltaSentAt = now;
        __serverEventPendingHash = '';
        __serverEventPendingTicks = 0;
      }
      __serverEventLastSentAt = now;
      if (includeFullStatus) __serverEventLastFullStatusAt = now;
      if (statusHasHud) __serverEventLastQuick = telemetry.quick || null;
      if (includeFullStatus) __serverEventLastIdentitySig = identitySig;
      if (out.ctConfigApplied) {
        // Confirma ao CT, em seguida, que a configuração já está persistida e
        // publica um snapshot completo pós-configuração.
        const t = setTimeout(() => {
          __serverEventBridgeTick('ct_config_applied').catch(() => {});
        }, 250);
        try { t.unref?.(); } catch {}
      }
      if (serverConfigPayload && __serverConfigCtPush && typeof __serverConfigCtPush.markPushed === 'function') {
        try {
          __serverConfigCtPush.markPushed({
            hash: (configPush && configPush.hash) || serverConfigPayload.configHash || '',
            reason: (configPush && configPush.reason) || reason
          });
        } catch {}
      }
      __appendServerEventBridgeLog('bridge_sent', {
        hostId,
        eventType: payload.eventType,
        stateHash: telemetry.stateHash,
        pendingTicks: __serverEventPendingTicks,
        configPushed: !!serverConfigPayload,
        configPushReason: (configPush && configPush.reason) || null,
        fotosCount: Number(telemetry && telemetry.quick && telemetry.quick.fotosCount || 0) || 0,
        status: out.status || null,
        source: out.source || null,
        attempt: Number(out.attempt || 0) || null,
        ctBaseUrl: out.ctBaseUrl || null,
        eventUrl: out.eventUrl || null,
        ctConfigApplied: !!out.ctConfigApplied,
        ctConfigError: out.ctConfigError || null
      });
    } else if (out && !out.skipped) {
      // Se falhou com config anexado, força retry no próximo tick (não marca pushed).
      if (serverConfigPayload && __serverConfigCtPush && typeof __serverConfigCtPush.requestPush === 'function') {
        try { __serverConfigCtPush.requestPush((configPush && configPush.reason) || 'retry_after_fail'); } catch {}
      }
      __appendServerEventBridgeLog('bridge_send_failed', {
        hostId,
        eventType: payload.eventType,
        stateHash: telemetry.stateHash,
        pendingTicks: __serverEventPendingTicks,
        configPushed: !!serverConfigPayload,
        error: out.error || 'unknown',
        status: out.status || null,
        source: out.source || null,
        attempt: Number(out.attempt || 0) || null,
        ctBaseUrl: out.ctBaseUrl || null,
        eventUrl: out.eventUrl || null
      });
      logger.warn('[SERVER_EVENT_BRIDGE] falha ao postar evento no CT', {
        error: out.error || 'unknown',
        status: out.status || null,
        source: out.source || null,
        attempt: Number(out.attempt || 0) || null,
        ctBaseUrl: out.ctBaseUrl || null,
        eventUrl: out.eventUrl || null
      });
    } else {
      __appendServerEventBridgeLog('bridge_send_skipped', {
        hostId,
        eventType: payload.eventType,
        reason: out && out.error ? String(out.error) : 'skipped'
      });
    }
    if (out && out.ok) {
      return {
        ok: true,
        status: Number(out.status || 0) || 0,
        eventType: payload.eventType,
        source: out.source || null
      };
    }
    return {
      ok: false,
      skipped: !!(out && out.skipped),
      error: String((out && out.error) || 'bridge_send_failed'),
      status: Number(out && out.status || 0) || 0
    };
  } catch (e) {
    __appendServerEventBridgeLog('bridge_tick_exception', { error: (e && e.message) || String(e) });
    logger.warn('[SERVER_EVENT_BRIDGE] tick falhou', { error: (e && e.message) || String(e) });
    return { ok: false, error: (e && e.message) || String(e) };
  } finally {
    if (__bridgeGen === __serverEventBridgeGen) {
      __serverEventBridgeInFlight = false;
      __serverEventBridgeStartedAt = 0;
    }
  }
}

function startServerEventBridge() {
  try {
    if (!SERVER_EVENT_BRIDGE_ENABLED) {
      try { logger.info('[SERVER_EVENT_BRIDGE] desativado (SERVER_EVENT_BRIDGE_ENABLED!=1)'); } catch {}
      try { forensicLog('OBS', 'server_event_bridge_disabled', { enabled: false }); } catch {}
      return;
    }
    if (__serverEventBridgeTimer) return;
    try { global.__serverEventBridgeTick = __serverEventBridgeTick; } catch {}
    try {
      if (!global.__DASHBOARD_REALTIME_STAMPED) {
        global.__DASHBOARD_REALTIME_STAMPED = true;
        const dashLog = path.join(__dirname, 'dados', 'logs', 'multi_engine.log');
        fs.mkdirSync(path.dirname(dashLog), { recursive: true });
        const tsDash = new Date().toISOString().replace('T', ' ').slice(0, 19);
        fs.appendFileSync(
          dashLog,
          tsDash + ' [DASHBOARD_REALTIME_OK] Debounces do jornal reduzidos para 250ms e sincronização da ponte configurada em alta velocidade.\n',
          'utf8'
        );
      }
    } catch {}
    __serverEventBridgeTick('boot').catch(() => {});
    __serverEventBridgeTimer = setInterval(() => {
      __serverEventBridgeTick('interval').catch(() => {});
    }, SERVER_EVENT_CHECK_INTERVAL_MS);
    try { __serverEventBridgeTimer.unref?.(); } catch {}
  } catch {}
}
// ===================== Fim Server Event Bridge =====================

// ===================== Middleware de autenticação (REMOVIDO) =====================

// Militar: Apenas arquivos públicos (UI) expostos. Backend nunca via HTTP!
// SERVIÇO ESTÁTICO EXCLUSIVO DA PASTA /public/
// Ultra-enterprise: desativa cache do painel para updates aparecerem imediatamente após self_update.
app.use((req, res, next) => {
  try {
    const p = String(req.path || '');
    if (p === '/' || p.endsWith('/index.html') || p.endsWith('.html') || p.endsWith('.js') || p.endsWith('.css')) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
      res.setHeader('Surrogate-Control', 'no-store');
    }
  } catch {}
  next();
});
app.use('/', express.static(path.join(__dirname, 'public')));
// NUNCA PERMITIDO: exposição de scripts ou backend!
// app.use('/', express.static(path.join(__dirname, 'scripts')));
// app.use('/scripts', express.static(path.join(__dirname, 'scripts')));

// ===================== CLUSTER MULTI-NODE =====================
let clusterClient = null;
let httpServer = null;
function __deltaProvisionDeliveryConfirmEnv() {
  try {
    // 1) URL canônica e rígida do confirm-delivery (balão azul)
    // Regra soberana: não derivar de envs genéricas nem hosts de VM/api.*
    const CT_CANONICAL_BASE = 'https://painel.convenientetecnologia.com';
    process.env.VIRTUS_DELTA_CT_DELIVERY_CONFIRM_URL = CT_CANONICAL_BASE;

    try {
      logger.info('[DELTA][CONFIRM][ENV] provisionado', {
        url: String(process.env.VIRTUS_DELTA_CT_DELIVERY_CONFIRM_URL || '').slice(0, 180) || null,
        has_delivery_secret: false,
        has_infra_secret: !!String(process.env.VIRTUS_DELTA_INFRA_SECRET || '').trim()
      });
    } catch {}
  } catch {}
}
async function bootCluster() {
  try { rotateForensicLogs24h(); } catch {}
  const { createCluster } = require('./scripts/clusterMaster.js');
  logger.info('[BOOT] Construindo cluster multi-node (auto)...');
  try {
    clusterClient = await createCluster(); // { plan, children, sendWorkerCommand, kill, detach }
  } catch (e) {
    logger.error('[BOOT] cluster falhou; o painel sobe do mesmo jeito', { error: (e && e.message) || String(e) }, e);
    clusterClient = {
      plan: { nodes: 0, perNode: { maxChromes: 0 } },
      children: [],
      silentConsole: true,
      adopting: false,
      sendWorkerCommand: async () => ({ ok: false, error: 'cluster_down' }),
      rebalance: async () => ({ ok: false, error: 'cluster_down' }),
      reshuffleFairIfIdle: async () => ({ ok: false, error: 'cluster_down' }),
      kill: async () => {},
      detach: async () => {},
      beginStop: () => {},
      haltRespawn: () => {},
      resumeAfterStop: () => {}
    };
  }
  logger.info('[BOOT] Cluster OK: nodes=' + clusterClient.plan.nodes + ' perNodeMax=' + clusterClient.plan.perNode.maxChromes + ' silentConsole=' + String(clusterClient.silentConsole !== false) + ' adopting=' + String(!!clusterClient.adopting));
}
// ===================== FIM CLUSTER MULTI-NODE =====================

// API endpoints (militar por arquivo de rota, modular, fácil de achar)
const apiClient = {
  sendWorkerCommand: (...args) => clusterClient.sendWorkerCommand(...args),
  ensureCellsRunning: (...args) => {
    if (!clusterClient || typeof clusterClient.ensureCellsRunning !== 'function') {
      return Promise.resolve({ ok: false, error: 'cluster_not_ready' });
    }
    return clusterClient.ensureCellsRunning(...args);
  },
  rebalance: (...args) => {
    if (!clusterClient || typeof clusterClient.rebalance !== 'function') {
      return Promise.resolve({ ok: false, error: 'cluster_not_ready' });
    }
    return clusterClient.rebalance(...args);
  },
  reshuffleFairIfIdle: (...args) => {
    if (!clusterClient || typeof clusterClient.reshuffleFairIfIdle !== 'function') {
      return Promise.resolve({ ok: false, error: 'cluster_not_ready', reshuffled: false });
    }
    return clusterClient.reshuffleFairIfIdle(...args);
  },
  kill: (...args) => {
    if (!clusterClient || typeof clusterClient.kill !== 'function') {
      return Promise.resolve({ ok: false, error: 'cluster_not_ready' });
    }
    return clusterClient.kill(...args);
  },
  beginStop: (...args) => {
    if (!clusterClient || typeof clusterClient.beginStop !== 'function') return;
    return clusterClient.beginStop(...args);
  },
  haltRespawn: (...args) => {
    if (clusterClient && typeof clusterClient.haltRespawn === 'function') return clusterClient.haltRespawn(...args);
    if (clusterClient && typeof clusterClient.beginStop === 'function') return clusterClient.beginStop(...args);
  },
  resumeAfterStop: (...args) => {
    if (!clusterClient || typeof clusterClient.resumeAfterStop !== 'function') return;
    return clusterClient.resumeAfterStop(...args);
  },
  chromeProvado: (nome) => {
    if (!clusterClient || typeof clusterClient.chromeProvado !== 'function') return null;
    return clusterClient.chromeProvado(nome);
  }
};
require('./scripts/api_status.js')(app, apiClient, fileStore);
require('./scripts/api_perfis.js')(app, apiClient, fileStore);
require('./scripts/api_robes.js')(app, apiClient, fileStore);
require('./scripts/api_cidades.js')(app, apiClient, fileStore);
require('./scripts/api_sys.js')(app, apiClient, fileStore);
require('./scripts/api_issues.js')(app, apiClient, fileStore);
require('./scripts/api_stock.js')(app);
// Se usar api_static.js/adicional, inclua aqui: require('./scripts/api_static.js')(app);

// Troque todos os console.log por logger.info conforme checklist
logger.info('[BOOT] Garantindo arquivos base...');
fileStore.ensureDesired();
fileStore.ensurePerfisJson();

// Pausa automática de 24h em todos os perfis no boot, se ativado por env
(async () => {
  if (process.env.ROBE_PAUSE_24H_ON_BOOT === '1') {
    const manifestStore = require('./scripts/manifestStore.js');
    const perfis = fileStore.loadPerfisJson();
    const plus24 = 24 * 60 * 60 * 1000;
    let count = 0;
    for (const p of perfis) {
      try {
        await manifestStore.update(p.nome, m => {
          m = m || {};
          m.robeCooldownUntil = Date.now() + plus24;
          m.robeCooldownRemainingMs = 0;
          m.robePauseReason = 'boot_hold';
          return m;
        });
        count++;
      } catch (e) {
        logger.warn('[BOOT][PAUSE24H] Falha ao pausar perfil: ' + p.nome + ' ' + (e && e.message || e));
      }
    }
    try {
      require('./scripts/issues.js').append('system', 'mil_action', `robe_pause_24h_on_boot applied to ${count}/${perfis.length} perfis`);
    } catch {}
    logger.info('[BOOT] ROBE_PAUSE_24H_ON_BOOT aplicado em ' + count + ' perfis');
  }
})();

// Health check endpoint (opcional)
app.get('/health', (req, res) => res.json({ ok: true, ts: Date.now() }));

function wipeStaleCellsBeforeListen() {
  let codeStale = false;
  let localeStale = false;
  let holdStopWorkers = false;
  try { codeStale = require('./scripts/cellLifecycle.js').isStampStale(); } catch {}
  try { localeStale = require('./scripts/cellLifecycle.js').isLocaleStale(); } catch {}
  try {
    if (String(process.env.CONVENIENTE_BOOT_SOURCE || '').trim().toLowerCase() === 'iniciar') {
      require('./scripts/bootIntent.js').setHumanHold({ reason: 'human_iniciar', by: 'index_boot' });
    }
  } catch {}
  try {
    const hold = require('./scripts/bootIntent.js').readHumanHold();
    holdStopWorkers = !!(hold && hold.active && require('./scripts/bootIntent.js').isStopWorkersHold(hold.reason));
  } catch {}
  if (codeStale || localeStale) {
    try {
      if (String(process.env.CONVENIENTE_BOOT_SOURCE || '').trim().toLowerCase() === 'iniciar') {
        require('./scripts/bootIntent.js').setHumanHold({ reason: 'human_iniciar', by: 'index_boot' });
      }
    } catch {}
    try {
      logger.info(codeStale
        ? '[BOOT] Código novo: mata células antes do painel.'
        : '[BOOT] País novo: mata células antes do painel para o Chrome nascer no fuso certo (idioma continua pt-BR).');
      require('./scripts/cellLifecycle.js').stopAllCells({
        reason: codeStale ? 'boot_code_stamp_stale' : 'boot_locale_mismatch'
      });
    } catch (e) {
      try { logger.warn('[BOOT] recycle antes do painel falhou', { error: (e && e.message) || String(e) }); } catch {}
    }
    return { wiped: true, codeStale: !!codeStale, localeStale: !!localeStale, holdStopWorkers };
  }
  if (holdStopWorkers) {
    try {
      logger.info('[BOOT] Encerrar ainda vale: mata leftover antes do painel.');
      require('./scripts/cellLifecycle.js').stopAllCells({ reason: 'boot_hold_stop_workers' });
    } catch (e) {
      try { logger.warn('[BOOT] leftover antes do painel falhou', { error: (e && e.message) || String(e) }); } catch {}
    }
    return { wiped: true, codeStale: false, holdStopWorkers: true };
  }
  return { wiped: false, codeStale: false, holdStopWorkers: false };
}

// Código novo / Encerrar: mata a árvore da célula ANTES do painel. Sem git pull, adota.
(async () => {
  const bootT0 = Date.now();
  const preWipe = wipeStaleCellsBeforeListen();
  if (!clusterClient) {
    clusterClient = {
      plan: { nodes: 0, perNode: { maxChromes: 0 } },
      children: [],
      silentConsole: true,
      adopting: false,
      sendWorkerCommand: async () => ({ ok: false, error: 'cluster_booting' }),
      rebalance: async () => ({ ok: false, error: 'cluster_booting' }),
      reshuffleFairIfIdle: async () => ({ ok: false, error: 'cluster_booting' }),
      kill: async () => {},
      detach: async () => {},
      beginStop: () => {},
      haltRespawn: () => {},
      resumeAfterStop: () => {},
      ensureCellsRunning: async () => ({ ok: false, error: 'cluster_booting' })
    };
  }
  try { __deltaProvisionDeliveryConfirmEnv(); } catch {}
  maybeBootstrapService().catch(() => {});
  maybeBootstrapGateBToken().catch((e) => {
    logger.warn('[GATE_B][BOOTSTRAP] falha no disparo em background', { error: (e && e.message) || String(e) });
  });
  try {
    Promise.resolve(
      require('./scripts/orphanReaper.js').reapCloudflaredOrphans({ reason: 'index_boot' })
    ).catch(() => {});
  } catch {}
  try {
    const phoneMode = require('./scripts/phoneProxyMode');
    const look = phoneMode.inspect();
    let edge = 'off';
    if (look.enabled === true) {
      const started = require('./scripts/phoneProxyEdge').start();
      edge = started && started.ok ? 'started' : String(started && started.reason || 'fail');
    }
    phoneMode.note('phone_proxy_boot', {
      enabled: look.enabled === true,
      reason: look.reason,
      ports: look.ports,
      edge
    });
  } catch (e) {
    try { logger.warn('[phone-proxy] edge nao armou', { error: (e && e.message) || String(e) }); } catch {}
  }

  httpServer = await new Promise((resolve, reject) => {
    const srv = app.listen(PORT, '127.0.0.1', () => {
      logger.info(`[START] Painel admin disponível em http://localhost:${PORT}/index.html`);
      logger.info('[SECURE] Servindo apenas arquivos de public/, backend protegido.');

      if (process.env.OPEN_CHROMIUM_ON_START == '1') {
        logger.info('[INFO] Abertura automática do Chromium: ATIVA (OPEN_CHROMIUM_ON_START=1)');
      } else {
        logger.info('[INFO] Abrir painel Chromium automaticamente está desativado (defina OPEN_CHROMIUM_ON_START=1 para ativar, se desejar).');
      }

      startServerEventBridge();
      networkRotation.startNetworkRotationScheduler({ port: PORT });
      dailyWindowScheduler.startDailyWindowScheduler({ port: PORT });
      terminalAccountCleanupScheduler.startTerminalAccountCleanupScheduler({ port: PORT });

      try {
        __edgeEnsureDeltaReplyOutboxDirsSync();
        let bootOutboxSize = 0;
        try {
          if (fs.existsSync(EDGE_DELTA_REPLY_OUTBOX_PATH)) {
            bootOutboxSize = Number(fs.statSync(EDGE_DELTA_REPLY_OUTBOX_PATH).size || 0) || 0;
          }
        } catch {}
        const bootTruncateBytes = Math.max(
          8 * 1024 * 1024,
          Number(process.env.EDGE_DELTA_REPLY_BOOT_TRUNCATE_BYTES || (32 * 1024 * 1024)) || (32 * 1024 * 1024)
        );
        if (bootOutboxSize >= bootTruncateBytes) {
          __edgeTruncateDeltaReplyOutboxSync({ reason: 'boot_auto_truncate_huge' });
        } else if (bootOutboxSize > (8 * 1024 * 1024)) {
          __edgeSeekDeltaReplyCursorToTailSync(bootOutboxSize, { keepBytes: 2 * 1024 * 1024 });
        }
        __edgeKickDeltaReplyPump();
      } catch {}
      try { __edgeKickStockProvisionPump(); } catch {}

      try {
        setImmediate(() => {
          try {
            require('./scripts/porteiroSync.js').sync({ reason: 'index_boot' });
          } catch (e) {
            try { logger.warn('[PORTEIRO-SYNC] falhou (best-effort)', { error: (e && e.message) || String(e) }); } catch {}
          }
        });
      } catch {}
      resolve(srv);
    });
    srv.on('error', (err) => {
      const code = err && err.code ? String(err.code) : '';
      const msg = (err && err.message) ? String(err.message) : String(err || 'listen_failed');
      try { logger.error('[START] painel não subiu', { code, error: msg, port: PORT }); } catch {}
      try { console.error('[START] painel não subiu na porta ' + PORT + ': ' + code + ' ' + msg); } catch {}
      reject(err);
    });
  });
  try { logger.info('[BOOT] painel no ar', { ms: Date.now() - bootT0 }); } catch {}
  try {
    const huge = require('./scripts/nativeCrashLog.js').archiveHugeJsonl();
    logger.info('[BOOT] jsonl_huge_archive', { results: huge });
  } catch (e) {
    try { logger.warn('[BOOT] jsonl_huge_archive falhou (best-effort)', { error: (e && e.message) || String(e) }); } catch {}
  }

  let startClosedOnBoot = String(process.env.CONVENIENTE_START_CLOSED_ON_BOOT || '1').trim() !== '0';
  let adoptingLiveCells = false;
  let codeStale = !!(preWipe && preWipe.codeStale);
  let holdStopWorkers = !!(preWipe && preWipe.holdStopWorkers);
  if (preWipe && preWipe.wiped) {
    adoptingLiveCells = false;
    startClosedOnBoot = true;
  } else {
    try { adoptingLiveCells = require('./scripts/cellRegistry.js').hasAliveCells(); } catch {}
    try { codeStale = require('./scripts/cellLifecycle.js').isStampStale(); } catch {}
    try {
      const hold = require('./scripts/bootIntent.js').readHumanHold();
      holdStopWorkers = !!(hold && hold.active && require('./scripts/bootIntent.js').isStopWorkersHold(hold.reason));
    } catch {}
  }
  if (adoptingLiveCells) {
    startClosedOnBoot = false;
    try { require('./scripts/bootIntent.js').clearHumanHold({ by: 'adopt_live_cells' }); } catch {}
    try { logger.info('[BOOT] Células vivas (mesmo código): adota, sem matar Chrome.'); } catch {}
  }
  const bootSrc = String(process.env.CONVENIENTE_BOOT_SOURCE || '').trim().toLowerCase();
  let workHoursSnap = null;
  try { workHoursSnap = require('./scripts/workHours.js').getWorkHoursDecision(); } catch {}
  try {
    const skipClosed = require('./scripts/workHours.js').shouldSkipStartClosedOnPorterBoot({
      bootSource: bootSrc,
      inWorkHours: !!(workHoursSnap && workHoursSnap.inWorkHours),
      holdStopWorkers
    });
    if (skipClosed) {
      startClosedOnBoot = false;
      try { logger.info('[BOOT] start-closed pulado: expediente, pedido no disco fica.', { reason: workHoursSnap && workHoursSnap.reason }); } catch {}
    }
  } catch {}
  try {
    if (startClosedOnBoot) {
      logger.info('[BOOT] start-closed: desired.active=false (aguardando clique).');
      const r = await fileStore.resetDesiredAllOffOnBoot({ reason: 'triagem_inbox_policy_manual_start' });
      if (r && r.ok === true) logger.info('[BOOT] start-closed aplicado', { changed: r.changed });
      else logger.warn('[BOOT] start-closed falhou (best-effort)', { error: r && r.error ? r.error : 'unknown' });
    } else if (adoptingLiveCells) {
      logger.info('[BOOT] start-closed pulado: adotando células vivas.');
    }
  } catch (e) {
    logger.warn('[BOOT] start-closed exceção (best-effort)', { error: (e && e.message) || String(e) });
  }

  if (startClosedOnBoot) {
    try {
      require('./scripts/orphanReaper.js').reapAllConvenienteChrome('index_boot_start_closed');
    } catch (e) {
      try { logger.warn('[BOOT] orphan reap chrome falhou (best-effort)', { error: (e && e.message) || String(e) }); } catch {}
    }
  } else if (!adoptingLiveCells && bootSrc === 'porteiro' && workHoursSnap && workHoursSnap.inWorkHours) {
    try {
      require('./scripts/orphanReaper.js').reapAllConvenienteChrome('index_boot_work_hours_orphan');
    } catch (e) {
      try { logger.warn('[BOOT] orphan reap chrome (expediente) falhou (best-effort)', { error: (e && e.message) || String(e) }); } catch {}
    }
  }
  try { logger.info('[BOOT] subindo células'); } catch {}
  await bootCluster();
  try { logger.info('[BOOT] cluster pronto', { ms: Date.now() - bootT0 }); } catch {}
  try {
    if (bootSrc === 'porteiro' || !adoptingLiveCells) {
      setTimeout(() => {
        try {
          require('./scripts/bootIntent.js').maybePorterOpenAllOnBoot({
            allCellsDead: adoptingLiveCells !== true,
            port: PORT
          }).catch(() => {});
        } catch {}
      }, 5000);
    }
  } catch {}
})();

// Tenta abrir sempre o painel no Chromium azul (agora OPT-IN)
if (process.env.OPEN_CHROMIUM_ON_START == '1') {
  setTimeout(() => {
    // Usar CHROME_PATH (variável de ambiente) como prioridade
    const defaultChromiumPaths = [
      'C:\\Users\\PC\\AppData\\Local\\Chromium\\Application\\chrome.exe',
      'C:\\Program Files\\Chromium\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Chromium\\Application\\chrome.exe',
      '/usr/bin/chromium-browser',
      '/usr/bin/chromium',
      '/Applications/Chromium.app/Contents/MacOS/Chromium'
    ];
    const painelUrl = `http://localhost:${PORT}/index.html`;

    (async () => {
      let opened = false;

      let chromiumPaths = defaultChromiumPaths;
      // Se CHROME_PATH estiver definido, tenta PRIMEIRO
      if (process.env.CHROME_PATH && process.env.CHROME_PATH.trim() !== '') {
        chromiumPaths = [process.env.CHROME_PATH.trim(), ...defaultChromiumPaths];
      }

      for (const chromium of chromiumPaths) {
        try {
          await open(painelUrl, {app: {name: chromium}});
          opened = true;
          break;
        } catch {}
      }
      // Se não achou Chromium, tenta abrir no 'chromium' da variável de ambiente ou path
      if (!opened) {
        try {
          await open(painelUrl, {app: {name: 'chromium'}});
          opened = true;
        } catch {}
      }
      // IMPORTANTE: não abrir no Chrome e nem no browser padrão.
      if (!opened) {
        logger.warn('[WARN] Não foi possível abrir automaticamente no Chromium. Abra manualmente: ' + painelUrl);
      }
    })();
  }, 1200); // Delay de 1.2s para garantir o servidor up antes do browser abrir
}

function __withTimeout(p, ms) {
  return Promise.race([
    Promise.resolve(p).catch(() => {}),
    new Promise((resolve) => setTimeout(resolve, Math.max(200, Number(ms) || 0)))
  ]);
}

let indexStopping = false;
async function handleIndexConsoleStop(kind) {
  if (indexStopping) return;
  indexStopping = true;
  setTimeout(() => { try { process.exit(0); } catch {} }, 7000);
  // Solta a 8088 na hora. Célula viva NÃO é index. Porteiro tem que poder religar o painel.
  try { if (httpServer && typeof httpServer.close === 'function') httpServer.close(); } catch {}
  let work = { yes: false, chrome: 0, desired: 0 };
  try { work = require('./scripts/cellLifecycle.js').browsersWorking(); } catch {}
  try {
    logger.info('[STOP] ' + String(kind || 'signal'), {
      browsersWorking: !!work.yes,
      chrome: work.chrome,
      desired: work.desired
    });
  } catch {}
  try {
    require('./scripts/indexLifecycle.js').append('index_console_stop', {
      kind: String(kind || ''),
      browsersWorking: !!work.yes,
      chrome: work.chrome,
      desired: work.desired
    });
  } catch {}
  let holdStopWorkers = false;
  try {
    const hold = require('./scripts/bootIntent.js').readHumanHold();
    holdStopWorkers = !!(hold && hold.active && require('./scripts/bootIntent.js').isStopWorkersHold(hold.reason));
  } catch {}
  if (work.yes && !holdStopWorkers) {
    try { logger.info('[STOP] navegadores trabalhando — células ficam, só o index sai'); } catch {}
    await __withTimeout(clusterClient && clusterClient.detach && clusterClient.detach(), 1500);
  } else {
    try { logger.info(holdStopWorkers ? '[STOP] Encerrar já pediu parar — index sai e leva as células' : '[STOP] sem navegador aberto — index sai e leva as células'); } catch {}
    if (clusterClient && typeof clusterClient.kill === 'function') {
      await __withTimeout(clusterClient.kill(), 5000);
    } else {
      try { require('./scripts/cellLifecycle.js').stopAllCells({ reason: 'index_ctrl_c_idle' }); } catch {}
    }
  }
  process.exit(0);
}

process.on('SIGINT', () => { handleIndexConsoleStop('SIGINT'); });
process.on('SIGTERM', () => { handleIndexConsoleStop('SIGTERM'); });

// P1: política consistente de erros globais (master).
// - Por padrão NÃO mata o processo (sem auto-restart neste ambiente).
// - Se o operador habilitar CONVENIENTE_FATAL_EXIT=1, sai com code=1 para evitar estado corrompido.
function fatalMaster(kind, e) {
  const msg = String((e && e.message) || e || '');
  if (/request aborted/i.test(msg) || (e && e.type === 'request.aborted')) return;
  try { logger.error(`[FATAL][MASTER] ${kind}`, { error: (e && e.message) ? e.message : e }, e); } catch {}
  try {
    if (String(process.env.CONVENIENTE_FATAL_EXIT || '').trim() === '1') {
      setTimeout(() => { try { process.exit(1); } catch {} }, 800);
    } else {
      try { logger.warn('[FATAL][MASTER] processo continua (CONVENIENTE_FATAL_EXIT!=1). Humano deve reiniciar: node index.js'); } catch {}
    }
  } catch {}
}
process.on('uncaughtException', (e) => fatalMaster('uncaughtException', e));
process.on('unhandledRejection', (e) => fatalMaster('unhandledRejection', e));
