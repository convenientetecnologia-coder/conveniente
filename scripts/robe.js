// scripts/robe.js
const fs = require('fs');
const path = require('path');
const os = require('os');
const { newPageDaConta, resolvePatchCoordsForProfile/*, ensureMinimizedWindowForPage*/ } = require('./browser.js');
const { detectLimitOverlayDeep, detectLimitOverlayEverywhere, detectLoginRequired, detectMarketplaceDisabled } = require('./browser.js');
const fotos = require('./fotos.js');       // autoridade central de fotos
const locais = require('./locais.js');     // controlador de rotação de localizações
const manifestStore = require('./manifestStore.js');
const stepLog = require('./stepLog.js');
const logger = require('./logger.js');
const provisionAudit = require('./provisionAudit.js');
const gatewayProxy = require('./gatewayProxy.js');
const connectLane = require('./connectLane.js');
const serverConfig = require('./serverConfig.js');
const itemTitleCatalog = require('./itemTitleCatalog.js');
const descricaoComposer = require('./descricaoComposer.js');
const { readCtConfig, normalizeCtBaseUrl } = require('./ctConfig.js');
const robePostPublishId = require('./robePostPublishId.js');
const robePostPublishRenew = require('./robePostPublishRenew.js');
const { pruneZeroClicks } = require('./marketplacePruneZeroClicks.js');
const { renewEngaged } = require('./marketplaceRenewEngaged.js');
const { SESSION_LIMIT_MS } = require('./marketplaceSellerSession');
const BUDGET_TOTAL_MS = 1_200_000;
const { createPublishedHistoryStore } = require('./publishedHistory.js');
const robeNavigationFlow = require('./robeNavigationFlow.js');
const anuncioFlow = require('./anuncioFlow.js');
const flowAlertFlags = require('./flowAlertFlags.js');
const batchPolicy = require('./robeBatchPolicy');
const listingHistory = require('./robeListingHistory');
const activeBatches = new Set();
const {
  safeClosePage,
  isPrimaryWorkPage,
  sweepAboutBlankPages,
  clearBlankSuppress,
  armBlankSuppress,
  isChromeProtocolSickError
} = require('./robeTabHygiene.js');

// Log de issues (robusto; falha silenciosa se não existir)
let issues = null;
try { issues = require('./issues.js'); } catch { issues = null; }

const DADOS_DIR = path.join(__dirname, '..', 'dados');
const PERFIS_JSON_PATH = path.join(DADOS_DIR, 'perfis.json');
const HOSTID_PATH = path.join(DADOS_DIR, 'hostid');
const ROBE_V2_QUEUE_PATH = path.join(DADOS_DIR, 'robe_v2_queue.json');
const ROBE_V2_QUEUE_LOCK_PATH = ROBE_V2_QUEUE_PATH + '.lock';
const ROBE_V2_REGEN_COOLDOWN_MS = 24 * 60 * 60 * 1000;
let robeV2RegenPromise = null;

// Sentinela para overlays/modais tardios do Facebook (Marketplace Create)
// Injeta MutationObserver e variáveis globais para sinalizar o popup
async function attachLimitOverlaySentinel(page) {
  try {
    await page.exposeFunction('__robeSetLimitOverlay', (payload) => {
      try {
        (window.top || window).___ROBE_LIMIT_OVERLAY__ = Object.assign((window.top || window).___ROBE_LIMIT_OVERLAY__ || {}, payload || {});
      } catch {}
    });
  } catch {}

  await page.evaluateOnNewDocument(() => {
    try {
      const TOP = (window.top || window);
      TOP.___ROBE_LIMIT_OVERLAY__ = { found: false, h2: '', body: '', ts: 0, where: '' };

      function textHitsLimitNormalized(t) {
        try { t = (t||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase(); } catch { t = (t||'').toLowerCase(); }
        if (/voce\s+nao\s+pode\s+(criar|publicar).*(classificados|anuncios|listagens?|itens?).*(no\s+momento|agora)/.test(t)) return true;
        if (/you\s+can(?:'|’)?t\s+(post|create|list).*right\s+now/.test(t)) return true;
        if (/no\s+es\s+posible\s+(crear|publicar).*(anuncios?|art[ií]culos?|listados?|publicaciones?).*(en\s+este\s+momento|ahora)/.test(t)) return true;
        if (/(temporar(?:y|io)|temporariamente|temporalmente)\s+(limit|limite)/.test(t) && /(items?|listings?|classificados|anuncios?)/.test(t)) return true;
        if (/limite\s+atingido/.test(t) || /limit\s+reached/.test(t) || /limite\s+alcanzado/.test(t)) return true;
        if (/(ha|h[áa])\s+um\s+limite\s+tempor/.test(t) && /(itens?|vender|publicar|marketplace)/.test(t)) return true;
        if (/(there('|’)?s|there\s+is)\s+a\s+temporar(?:y)?\s+limit/.test(t) && /(how\s+many\s+items\s+you\s+(can|may)\s+(list|sell)|marketplace)/.test(t)) return true;
        if (/you(?:'|’)?re\s+temporar(?:ily)?\s+(blocked|restricted).*(post|create|list)/.test(t)) return true;
        if (/voce\s+esta\s+(?:bloqueado\s+temporariamente|temporariamente\s+bloqueado)/.test(t)) return true;
        return false;
      }

      function deepScanLimitOverlayInDocument(doc) {
        function norm(s) { try { return (s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase(); } catch { return (s||'').toLowerCase(); } }
        function getAllRoots(d) {
          const roots = [d];
          const walker = d.createTreeWalker(d, NodeFilter.SHOW_ELEMENT);
          let n = walker.currentNode;
          while (n) { if (n.shadowRoot) roots.push(n.shadowRoot); n = walker.nextNode(); }
          return roots;
        }
        function scanRoot(R){
          const heads = Array.from(R.querySelectorAll('h1,h2')).slice(0,50);
          for (const h of heads) {
            const ht = norm(h.innerText || h.textContent || '');
            if (textHitsLimitNormalized(ht)) return { found:true, where:'headline', snippet:(h.innerText||h.textContent||'').slice(0,200) };
          }
          const nodes = Array.from(R.querySelectorAll('h1,h2,div,span,p,section,button,[role="dialog"],[aria-modal="true"]')).slice(0,3000);
          for (const el of nodes) {
            const t = norm(el.innerText || el.textContent || '');
            if (textHitsLimitNormalized(t)) {
              return { found:true, where: (el.getAttribute && (el.getAttribute('role') === 'dialog' || el.getAttribute('aria-modal') === 'true')) ? 'dialog_any':'global_any', snippet: (el.innerText || el.textContent || '').slice(0,200) };
            }
          }
          return { found:false };
        }
        const roots = getAllRoots(doc);
        for (const R of roots) {
          const r = scanRoot(R);
          if (r && r.found) {
            TOP.___ROBE_LIMIT_OVERLAY__ = { found:true, where:r.where, h2:r.snippet, body:r.snippet, ts:Date.now() };
            return true;
          }
        }
        return false;
      }

      function scanAndSet() {
        try { if (TOP.___ROBE_LIMIT_OVERLAY__ && TOP.___ROBE_LIMIT_OVERLAY__.found) return; } catch {}
        try {
          deepScanLimitOverlayInDocument(document);
        } catch {}
      }
      scanAndSet();
      try {
        const mo = new MutationObserver(() => scanAndSet());
        mo.observe(document.documentElement, { childList:true, subtree:true, attributes:true, characterData:false });
        TOP.___ROBE_LIMIT_OBS__ = mo;
      } catch {}
    } catch {}
  });
}

async function waitSentinelLimitOverlay(page, timeoutMs = 10000) {
  try {
    const ok = await page.waitForFunction(() => {
      const TOP = (window.top || window);
      return !!(TOP.___ROBE_LIMIT_OVERLAY__ && TOP.___ROBE_LIMIT_OVERLAY__.found === true);
    }, { timeout: timeoutMs, polling: 100 });
    if (ok) {
      return await page.evaluate(() => (window.top||window).___ROBE_LIMIT_OVERLAY__ || { found:false });
    }
  } catch {}
  return null;
}

function makeRobeLoginRequiredError(det = {}) {
  const reason = String((det && det.reason) || 'login_required');
  const source = String((det && det.domain) || 'facebook');
  const e = new Error(`ROBE_LOGIN_REQUIRED:${reason}`);
  e.ROBE_LOGIN_REQUIRED = true;
  e.loginReason = reason;
  e.loginSource = source;
  return e;
}

function makeRobeMarketplaceDisabledError(det = {}) {
  const reason = String((det && det.reason) || 'cannot_buy_or_sell');
  const snippet = String((det && det.snippet) || '');
  const e = new Error(`ROBE_MARKETPLACE_DISABLED:${reason}`);
  e.ROBE_MARKETPLACE_DISABLED = true;
  e.marketplaceDisabledReason = reason;
  e.marketplaceDisabledSnippet = snippet;
  e.marketplaceDisabledSource = 'robe_create_item';
  return e;
}

function makeRobeProbeFailedError(where = 'robe_action') {
  const e = new Error(`ROBE_PROBE_FAILED:${where}`);
  e.ROBE_PROBE_FAILED = true;
  return e;
}

// FAST-PROBE: detecção ultra-rápida (1.8s) de overlay/limite na página de criação
async function fastDetectPostingLimit(page, { timeoutMs = 1800 } = {}) {
  try {
    const handle = await page.waitForFunction(() => {
      const TOP = (window.top || window);
      if (TOP.___ROBE_LIMIT_OVERLAY__ && TOP.___ROBE_LIMIT_OVERLAY__.found) {
        return TOP.___ROBE_LIMIT_OVERLAY__;
      }
      // deep scan instantâneo como fallback
      function textHitsLimitNormalized(t) {
        try { t = (t||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase(); } catch { t = (t||'').toLowerCase(); }
        if (/voce\s+nao\s+pode\s+(criar|publicar).*(classificados|anuncios|listagens?|itens?).*(no\s+momento|agora)/.test(t)) return true;
        if (/you\s+can(?:'|’)?t\s+(post|create|list).*right\s+now/.test(t)) return true;
        if (/no\s+es\s+posible\s+(crear|publicar).*(anuncios?|art[ií]culos?|listados?|publicaciones?).*(en\s+este\s+momento|ahora)/.test(t)) return true;
        if (/(temporar(?:y|io)|temporariamente|temporalmente)\s+(limit|limite)/.test(t) && /(items?|listings?|classificados|anuncios?)/.test(t)) return true;
        if (/limite\s+atingido/.test(t) || /limit\s+reached/.test(t) || /limite\s+alcanzado/.test(t)) return true;
        if (/(ha|h[áa])\s+um\s+limite\s+tempor/.test(t) && /(itens?|vender|publicar|marketplace)/.test(t)) return true;
        if (/(there('|’)?s|there\s+is)\s+a\s+temporar(?:y)?\s+limit/.test(t) && /(how\s+many\s+items\s+you\s+(can|may)\s+(list|sell)|marketplace)/.test(t)) return true;
        if (/you(?:'|’)?re\s+temporar(?:ily)?\s+(blocked|restricted).*(post|create|list)/.test(t)) return true;
        if (/voce\s+esta\s+(?:bloqueado\s+temporariamente|temporariamente\s+bloqueado)/.test(t)) return true;
        return false;
      }
      function deepScanLimitOverlayInDocument(doc) {
        const TOP2 = (window.top || window);
        function norm(s) { try { return (s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase(); } catch { return (s||'').toLowerCase(); } }
        function getAllRoots(d) {
          const roots = [d];
          const walker = d.createTreeWalker(d, NodeFilter.SHOW_ELEMENT);
          let n = walker.currentNode;
          while (n) { if (n.shadowRoot) roots.push(n.shadowRoot); n = walker.nextNode(); }
          return roots;
        }
        function scanRoot(R){
          const heads = Array.from(R.querySelectorAll('h1,h2')).slice(0,50);
          for (const h of heads) {
            const ht = norm(h.innerText || h.textContent || '');
            if (textHitsLimitNormalized(ht)) return { found:true, where:'headline', snippet:(h.innerText||h.textContent||'').slice(0,200) };
          }
          const nodes = Array.from(R.querySelectorAll('h1,h2,div,span,p,section,button,[role="dialog"],[aria-modal="true"]')).slice(0,3000);
          for (const el of nodes) {
            const t = norm(el.innerText || el.textContent || '');
            if (textHitsLimitNormalized(t)) {
              return { found:true, where: (el.getAttribute && (el.getAttribute('role') === 'dialog' || el.getAttribute('aria-modal') === 'true')) ? 'dialog_any':'global_any', snippet: (el.innerText || el.textContent || '').slice(0,200) };
            }
          }
          return { found:false };
        }
        const roots = getAllRoots(doc);
        for (const R of roots) {
          const r = scanRoot(R);
          if (r && r.found) {
            TOP2.___ROBE_LIMIT_OVERLAY__ = { found:true, where:r.where, h2:r.snippet, body:r.snippet, ts:Date.now() };
            return true;
          }
        }
        return false;
      }
      const hit = deepScanLimitOverlayInDocument(document);
      return hit ? (window.top||window).___ROBE_LIMIT_OVERLAY__ : false;
    }, { timeout: timeoutMs, polling: 100 });
    if (!handle) return null;
    const v = await handle.jsonValue().catch(() => null);
    return v && v.found ? v : null;
  } catch { return null; }
}

// Helpers básicos
const ROBE_HUMAN_PAUSE_MIN_MS = Math.max(120, parseInt(process.env.ROBE_HUMAN_PAUSE_MIN_MS || '220', 10) || 220);
const ROBE_HUMAN_PAUSE_JITTER_MS = Math.max(0, parseInt(process.env.ROBE_HUMAN_PAUSE_JITTER_MS || '180', 10) || 180);
const ROBE_CLICK_DELAY_MIN_MS = Math.max(60, parseInt(process.env.ROBE_CLICK_DELAY_MIN_MS || '110', 10) || 110);
const ROBE_CLICK_DELAY_MAX_MS = Math.max(ROBE_CLICK_DELAY_MIN_MS, parseInt(process.env.ROBE_CLICK_DELAY_MAX_MS || '220', 10) || 220);
const ROBE_TYPE_DELAY_MIN_MS = Math.max(35, parseInt(process.env.ROBE_TYPE_DELAY_MIN_MS || '45', 10) || 45);
const ROBE_TYPE_DELAY_MAX_MS = Math.max(ROBE_TYPE_DELAY_MIN_MS, parseInt(process.env.ROBE_TYPE_DELAY_MAX_MS || '95', 10) || 95);
function toHumanPauseMs(ms) {
  const raw = Math.max(0, Number(ms) || 0);
  if (raw === 0) return 0;
  if (raw >= ROBE_HUMAN_PAUSE_MIN_MS) return raw;
  return ROBE_HUMAN_PAUSE_MIN_MS + Math.floor(Math.random() * (ROBE_HUMAN_PAUSE_JITTER_MS + 1));
}
const sleep = (ms) => new Promise(r => setTimeout(r, toHumanPauseMs(ms)));
const jitter = (min, max) => min + Math.floor(Math.random() * (max - min + 1));

// Humanização da criação do classificado:
// Readiness and typing already consume time; do not add eight dead waits on top.
const ROBE_POST_HUMANIZE_ENABLED = String(process.env.ROBE_POST_HUMANIZE_ENABLED || '1').trim() !== '0';
const ROBE_POST_COMPOSE_MIN_MS = Math.max(8_000, parseInt(process.env.ROBE_POST_COMPOSE_MIN_MS || '120000', 10) || 120000);
const ROBE_POST_COMPOSE_MAX_MS = Math.max(ROBE_POST_COMPOSE_MIN_MS, parseInt(process.env.ROBE_POST_COMPOSE_MAX_MS || '180000', 10) || 180000);
const ROBE_POST_PHASE_MIN_MS = Math.max(2000, parseInt(process.env.ROBE_POST_PHASE_MIN_MS || '2000', 10) || 2000);
const ROBE_TITLE_TYPE_DELAY_MIN_MS = Math.max(20, parseInt(process.env.ROBE_TITLE_TYPE_DELAY_MIN_MS || '45', 10) || 45);
const ROBE_TITLE_TYPE_DELAY_MAX_MS = Math.max(ROBE_TITLE_TYPE_DELAY_MIN_MS, parseInt(process.env.ROBE_TITLE_TYPE_DELAY_MAX_MS || '125', 10) || 125);
const ROBE_PRICE_TYPE_DELAY_MIN_MS = Math.max(12, parseInt(process.env.ROBE_PRICE_TYPE_DELAY_MIN_MS || '35', 10) || 35);
const ROBE_PRICE_TYPE_DELAY_MAX_MS = Math.max(ROBE_PRICE_TYPE_DELAY_MIN_MS, parseInt(process.env.ROBE_PRICE_TYPE_DELAY_MAX_MS || '90', 10) || 90);
const ROBE_DESC_TYPE_DELAY_MIN_MS = Math.max(8, parseInt(process.env.ROBE_DESC_TYPE_DELAY_MIN_MS || '24', 10) || 24);
const ROBE_DESC_TYPE_DELAY_MAX_MS = Math.max(ROBE_DESC_TYPE_DELAY_MIN_MS, parseInt(process.env.ROBE_DESC_TYPE_DELAY_MAX_MS || '70', 10) || 70);

const ROBE_COMPOSE_PHASES = [
  'before_upload',
  'before_title',
  'before_price',
  'before_category',
  'before_condition',
  'before_description',
  'before_location',
  'before_publish'
];

function createComposeTimingPlan() {
  if (!ROBE_POST_HUMANIZE_ENABLED) return null;
  const phaseCount = ROBE_COMPOSE_PHASES.length;
  const targetMs = jitter(ROBE_POST_COMPOSE_MIN_MS, ROBE_POST_COMPOSE_MAX_MS);
  const minPerPhase = Math.max(0, ROBE_POST_PHASE_MIN_MS);
  const base = minPerPhase * phaseCount;
  const total = Math.max(targetMs, base);
  const remaining = Math.max(0, total - base);
  const weights = ROBE_COMPOSE_PHASES.map(() => Math.max(0.0001, Math.random()));
  const weightSum = weights.reduce((a, b) => a + b, 0);
  const slots = {};
  let assigned = 0;

  for (let i = 0; i < ROBE_COMPOSE_PHASES.length; i++) {
    const phase = ROBE_COMPOSE_PHASES[i];
    const fraction = weights[i] / weightSum;
    const extra = Math.floor(remaining * fraction);
    const ms = minPerPhase + extra;
    slots[phase] = ms;
    assigned += ms;
  }

  // Ajuste final para bater total exatamente (distribui sobras de 1ms).
  let leftover = total - assigned;
  let idx = 0;
  while (leftover > 0) {
    const phase = ROBE_COMPOSE_PHASES[idx % ROBE_COMPOSE_PHASES.length];
    slots[phase] += 1;
    leftover -= 1;
    idx += 1;
  }

  return {
    enabled: true,
    totalTargetMs: total,
    slots,
    creditElapsed: true,
    pacedTargetMs: 0,
    startedAt: 0
  };
}

function markComposeStart(plan) {
  if (!plan || !plan.enabled) return;
  plan.startedAt = Date.now();
}

async function waitBeforeComposeAction(plan, phase, { nome = '', attId = '', page = null, prepareCategory = null } = {}) {
  if (page) {
    let observed;
    try {
      if (phase === 'before_description' || phase === 'before_location') {
        const field = phase === 'before_description' ? 'Descrição' : 'Localização';
        await require('./robeFormDetails').ensureField(page, field, {
          timeoutMs: field === 'Descrição' ? 60000 : 90000,
          allowNext: field === 'Localização',
          prepareCategory: field === 'Descrição' ? prepareCategory : null,
          onEvent: row => stepLog.appendJSONL(nome || 'system', 'robe', { attempt: attId || undefined, ...row })
        });
      }
      observed = await require('./robeComposeReady').ensure(page, phase);
    } catch (error) {
      observed = error.composeEvidence;
      throw error;
    } finally {
      if (observed && nome && attId && (!observed.ready || !plan?.controlReported)) {
        if (plan) plan.controlReported = true;
        try { stepLog.appendJSONL(nome, 'robe', {attempt:attId,step:'compose_control_proof',phase,ready:observed.ready,reason:observed.reason,placement:observed.placement}); } catch {}
      }
    }
  }
  if (!plan || !plan.enabled) {
    await require('./uiCadence').pause(page, 250, 700);
    return;
  }
  const plannedMs = Math.max(plan.creditElapsed ? 2000 : 4000, Number((plan.slots && plan.slots[phase]) || 0));
  const elapsedMs=plan.startedAt?Math.max(0,Date.now()-plan.startedAt):0;
  if(plan.creditElapsed)plan.pacedTargetMs=(plan.pacedTargetMs||0)+plannedMs;
  const neededMs=plan.creditElapsed?Math.max(0,plan.pacedTargetMs-elapsedMs):plannedMs;
  // Mandatory pacing keeps a reserve for typing and publication checks.
  // Never extend the connection authority's deadline or skip the pause.
  const reserveMs = phase === 'before_publish' ? 40000 : 90000;
  const availableMs = page ? require('./interactionBudget').timeout(page, neededMs + reserveMs) : neededMs + reserveMs;
  const waitMs = Math.min(neededMs, Math.max(0, availableMs - reserveMs));
  if (waitMs < neededMs) {
    try { stepLog.appendJSONL(nome || 'system', 'robe', { attempt: attId || undefined,
      step: 'compose_pacing_budget', phase, plannedMs, reserveMs, reason: 'insufficient_paced_action_budget' }); } catch {}
    throw Object.assign(Error('ui_cadence_budget_insufficient'), { code: 'ui_cadence_budget_insufficient' });
  }
  const elapsedBeforeMs = plan.startedAt ? Math.max(0, Date.now() - plan.startedAt) : null;
  try {
    stepLog.appendJSONL(nome || 'system', 'robe', {
      attempt: attId || undefined,
      step: 'humanize_compose_pre_action_wait',
      phase: String(phase || 'unknown'),
      waitMs,
      plannedMs,
      elapsedBeforeMs,
      totalTargetMs: Number(plan.totalTargetMs || 0)
    });
  } catch {}
  await require('./uiCadence').wait(page, waitMs, { reserveMs });
}

// PATCH MILITAR — Constantes de limit_posting
const LIMIT_POSTING_REASON = 'limit_posting';
const LIMIT_POSTING_MS = 24 * 60 * 60 * 1000;
const MARKETPLACE_RATE_LIMIT_ERR = 'marketplace_rate_limit_1675004';

// Guards ABSOLUTOS para abortar fluxo pós-limit
const ABORT_LIMIT_POSTING = 'LIMIT_POSTING_ABORT';

function throwAbortLimitPosting() {
  const e = new Error(ABORT_LIMIT_POSTING);
  e.LIMIT_POSTING = true;
  throw e;
}

async function applyLimitPostingAndAbort({ page, nome, attId, where, overlaySnapshot }) {
  const rateLimit = require('./robeRateLimit');
  if (rateLimit.temporaryBlockText([overlaySnapshot?.h2, overlaySnapshot?.body, overlaySnapshot?.snippet].filter(Boolean).join(' '))) {
    page.__ctRobeRateLimited = true;
    require('./interactionBudget').setPageDeadline(page, Date.now());
    await require('./accountRateLimitGuard').trip(page,nome, { source: where, onEvent: row => stepLog.appendJSONL(nome, 'robe', { attempt: attId, ...row }) });
    page.__ctRobeRateLimitedPersisted = true;
    try { await safeClosePage(page); } catch {}
    throw Object.assign(Error('robe_rate_limited'), { ROBE_RATE_LIMITED: true });
  }
  logger.warn('[ROBE] Limit posting detectado - aplicando pausa 24h', { nome, attId, where, overlay: overlaySnapshot || null });
  // Snapshot do manifest antes
  // Logging stack trace no evento critical (limit_posting)
  const stack = (new Error('limit_posting')).stack;
  try { if (issues && typeof issues.append === 'function') { await issues.append(nome, 'mil_action', 'limit_posting_apply ' + (stack||'')); } } catch {}

  const manBefore = await manifestStore.read(nome).catch(()=>null);

  stepLog.appendJSONL(nome, 'robe', { attempt: attId, step: 'limit_overlay_detected', where });

  // Log detalhado do overlay (h2/body/ts)
  try {
    if (overlaySnapshot && (overlaySnapshot.h2 || overlaySnapshot.body)) {
      stepLog.appendJSONL(nome, 'robe', {
        attempt: attId,
        step: 'limit_overlay_snapshot',
        h2: String(overlaySnapshot.h2 || '').slice(0, 200),
        body: String(overlaySnapshot.body || '').slice(0, 400),
        ts: overlaySnapshot.ts || Date.now()
      });
      if (issues && typeof issues.append === 'function') {
        await issues.append(nome, 'mil_action',
          `limit_post_overlay where=${where} h2="${String(overlaySnapshot.h2||'').slice(0,120)}" body="${String(overlaySnapshot.body||'').slice(0,180)}"`);
      }
    }
  } catch {}

  // Pause hard 24h
  await manifestStore.update(nome, m => {
    m = m || {};
    m.robeLimitPostingLastAt = Date.now();
    m.robeCooldownUntil = Date.now() + LIMIT_POSTING_MS;
    m.robeCooldownRemainingMs = 0;
    m.robePauseReason = LIMIT_POSTING_REASON;
    return m;
  });

  // Log old/new mudanças no manifest
  try {
    const manAfter = await manifestStore.read(nome).catch(()=>null);
    const oldUntil = (manBefore && manBefore.robeCooldownUntil) || 0;
    const oldReason = (manBefore && manBefore.robePauseReason) || '';
    const newUntil = (manAfter && manAfter.robeCooldownUntil) || 0;
    const newReason = (manAfter && manAfter.robePauseReason) || '';
    stepLog.appendJSONL(nome, 'robe', {
      attempt: attId,
      step: 'pause_24h_applied',
      oldUntil, newUntil, oldReason, newReason
    });
    if (issues && typeof issues.append === 'function') {
      await issues.append(nome, 'mil_action',
        `limit_posting_manifest_update old_until=${oldUntil} new_until=${newUntil} old_reason=${oldReason} new_reason=${newReason}`);
    }
  } catch {}

  // Logs e fechamento
  stepLog.appendJSONL(nome, 'robe', { attempt: attId, step: 'abort_flow', reason: LIMIT_POSTING_REASON, pageClosed: true });
  try { await issues.append(nome, 'robe_error', 'limit_posting_detected: pausa 24h aplicada'); } catch {}
  try { await safeClosePage(page); } catch {}

  throwAbortLimitPosting();
}

// Adicionar helper local para logar issues (assíncrono e silencioso)
async function logIssue(nome, type, message) {
  try {
    if (issues && typeof issues.append === 'function') {
      await issues.append(nome, type, message);
    }
  } catch {
    // silencioso
  }
}

// Polyfill de XPath para garantir compatibilidade total
async function ensureXPathPolyfill(page) {
  if (typeof page.$x === 'function') return;
  page.$x = async function(xpath) {
    const arrHandle = await page.evaluateHandle((xp) => {
      const res = document.evaluate(xp, document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
      const out = [];
      for (let i = 0; i < res.snapshotLength; i++) {
        out.push(res.snapshotItem(i));
      }
      return out;
    }, xpath);
    const props = await arrHandle.getProperties();
    const result = [];
    for (const handle of props.values()) {
      const el = handle.asElement ? handle.asElement() : null;
      if (el) result.push(el);
      else { try { handle.dispose && handle.dispose(); } catch {} }
    }
    try { arrHandle.dispose && arrHandle.dispose(); } catch {}
    return result;
  };
}

// IO seguro
function readJsonSafe(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function pickRandomItemTitulo(size, onSelection = () => {}) {
  const cfg = serverConfig.readServerConfigEffective();
  const requestedPack = cfg?.robe?.itemTitlesPack || serverConfig.ITEM_TITLES_PACK_DEFAULT;
  let pack = requestedPack, fallback = null;
  if (pack === 'titulosPMG') {
    const file = itemTitleCatalog.sizedFile(size);
    if (file) {
      try {
        const title = itemTitleCatalog.pickSized(size);
        onSelection({ pack, file, fallback: null });
        return title;
      } catch (error) { fallback = String(error.code || error.message).slice(0, 160); }
    } else fallback = 'photo_size_unknown';
    pack = 'tituloscampeoes';
  }
  const primary = serverConfig.resolveItemTitlesPath(pack);
  if (path.basename(primary) === itemTitleCatalog.FILE) {
    const title = itemTitleCatalog.pick(primary, size);
    onSelection({ pack, requestedPack, file: path.basename(primary), fallback });
    return title;
  }
  const titulos = readJsonSafe(primary, []);
  const list = Array.isArray(titulos)
    ? titulos.map((s) => String(s || '').trim()).filter(Boolean)
    : [];
  if (!list.length) throw new Error('titulos_pack_vazio');
  onSelection({ pack, requestedPack, file: path.basename(primary), fallback });
  return list[Math.floor(Math.random() * list.length)];
}
function writeJsonAtomic(file, dataObj) {
  try {
    const dir = path.dirname(file);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(dataObj, null, 2));
    try { fs.unlinkSync(file); } catch {}
    try { fs.renameSync(tmp, file); }
    catch {
      fs.copyFileSync(tmp, file);
      try { fs.unlinkSync(tmp); } catch {}
    }
    return true;
  } catch { return false; }
}

function cityNormKey(v) {
  return String(v || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('pt-BR')
    .trim();
}

function readHostIdSafe() {
  try {
    if (!fs.existsSync(HOSTID_PATH)) return '';
    return String(fs.readFileSync(HOSTID_PATH, 'utf8') || '').trim();
  } catch {
    return '';
  }
}

function loadTotalProfilesCount() {
  try {
    const arr = readJsonSafe(PERFIS_JSON_PATH, []);
    if (!Array.isArray(arr)) return 0;
    return arr.filter((p) => p && String(p.nome || '').trim()).length;
  } catch {
    return 0;
  }
}

function resolveCtSecretConfig() {
  const cfg = readCtConfig();
  let base = normalizeCtBaseUrl((cfg && cfg.ctBaseUrl) || process.env.CT_BASE_URL || process.env.CT_URL || '');
  // Mesmo fallback do worker: se ctBaseUrl foi limpo (ex.: ngrok bloqueado),
  // ainda resolve a base canônica via notifierEndpoints.
  if (!base) {
    try {
      const { notifierBaseFromEndpoints } = require('./notifierEndpoints');
      base = normalizeCtBaseUrl(String(notifierBaseFromEndpoints() || ''));
    } catch {}
  }
  let secret = String((cfg && cfg.logIngestSecret) || process.env.LOG_INGEST_SECRET || '').trim();
  if (!base) return { ok: false, error: 'ct_config_missing' };
  base = base.replace(/\/+$/, '');
  return { ok: true, base, secret };
}

function defaultRobeV2QueueState() {
  return {
    version: 1,
    updatedAt: 0,
    planGeneratedAt: 0,
    planValidUntil: 0,
    planTargetN: 0,
    queue: [],
    consumedTotal: 0,
    lastBlock: null,
    lastBlockStartAtConsumedTotal: 0,
    lastBlockQueueLen: 0,
    prefetchThreshold: 20,
    regenPending: false,
    regenInFlightId: null,
    lastRegenAt: 0,
    failures: { count: 0, lastAt: 0, backoffUntil: 0 },
    meta: null
  };
}

function normalizeRobeQueueRawItem(x) {
  if (typeof x === 'string') {
    const city = String(x || '').trim();
    return city || null;
  }
  if (x && typeof x === 'object') {
    const city = String(x.city || x.cidade || '').trim();
    if (!city) return null;
    const sizeRaw = String(x.size || x.tamanho || '').trim().toUpperCase();
    const size = (sizeRaw === 'P' || sizeRaw === 'M' || sizeRaw === 'G') ? sizeRaw : null;
    const scopeRaw = String(x.scope || '').trim().toLowerCase();
    const scope = (scopeRaw === 'directed' || scopeRaw === 'universal' || scopeRaw === 'city_fallback') ? scopeRaw : null;
    const neighborhoodId = String(x.neighborhoodId || x.neighborhood_id || '').trim() || null;
    const neighborhoodName = String(x.neighborhoodName || x.neighborhood_name || x.bairro || '').trim() || null;
    const locationPool = Array.isArray(x.locationPool || x.location_pool)
      ? (x.locationPool || x.location_pool).map((row) => String(row == null ? '' : row).trim()).filter(Boolean)
      : null;
    const boost = x.boost === true || x.reforco === true;
    return { city, size, scope, neighborhoodId, neighborhoodName, locationPool, boost };
  }
  return null;
}

function robeQueueItemToSlot(item) {
  const n = normalizeRobeQueueRawItem(item);
  if (!n) return { city: '', size: null, scope: null, neighborhoodId: null, neighborhoodName: null, locationPool: null, boost: false };
  if (typeof n === 'string') return { city: n, size: null, scope: null, neighborhoodId: null, neighborhoodName: null, locationPool: null, boost: false };
  return {
    city: String(n.city || '').trim(),
    size: n.size || null,
    scope: n.scope || null,
    neighborhoodId: n.neighborhoodId || null,
    neighborhoodName: n.neighborhoodName || null,
    locationPool: Array.isArray(n.locationPool) ? n.locationPool.slice() : null,
    boost: n.boost === true
  };
}

function formatRobeQueueItemLabel(item) {
  const slot = robeQueueItemToSlot(item);
  if (!slot.city) return '';
  let label = slot.city;
  if (slot.scope === 'directed' && (slot.neighborhoodName || slot.neighborhoodId)) {
    label += ` > ${slot.neighborhoodName || slot.neighborhoodId}`;
  } else if (slot.scope === 'universal') {
    label += slot.neighborhoodName ? ` > [universal] ${slot.neighborhoodName}` : ' > [universal]';
  } else if (slot.scope === 'city_fallback') {
    label += ' > [cidade inteira]';
  }
  if (slot.size) label = `${label} [${slot.size}]`;
  if (slot.boost) label += ' [reforço]';
  return label;
}

function getRobeQueueCountryId(cfg) {
  try {
    const id = cfg && cfg.country && cfg.country.id ? String(cfg.country.id || '').trim().toLowerCase() : '';
    if (id) return id;
  } catch {}
  try {
    const pack = serverConfig.readCountryPackEffective();
    if (pack && pack.id) return String(pack.id || '').trim().toLowerCase() || 'br';
  } catch {}
  return 'br';
}

function clearRobeV2LastBlockState(state, reason = '') {
  if (!state || typeof state !== 'object') return state;
  state.lastBlock = null;
  state.lastBlockQueueLen = 0;
  state.lastBlockStartAtConsumedTotal = Math.max(0, Number(state.consumedTotal || 0) || 0);
  const nextMeta = {
    ...(state.meta && typeof state.meta === 'object' ? state.meta : {}),
    lastBlockClearedAt: Date.now(),
    lastBlockClearedReason: String(reason || 'manual').slice(0, 120)
  };
  try {
    delete nextMeta.lastError;
    delete nextMeta.lastErrorAt;
  } catch {}
  state.meta = nextMeta;
  return state;
}

function readRobeV2QueueState() {
  const d = defaultRobeV2QueueState();
  const raw = readJsonSafe(ROBE_V2_QUEUE_PATH, d);
  if (!raw || typeof raw !== 'object') return d;
  const q = Array.isArray(raw.queue)
    ? raw.queue.map(normalizeRobeQueueRawItem).filter(Boolean)
    : [];
  const f = (raw.failures && typeof raw.failures === 'object') ? raw.failures : {};
  return {
    ...d,
    ...raw,
    queue: q,
    consumedTotal: Math.max(0, Number(raw.consumedTotal || 0) || 0),
    lastBlock: (raw.lastBlock && typeof raw.lastBlock === 'object') ? raw.lastBlock : null,
    lastBlockStartAtConsumedTotal: Math.max(0, Number(raw.lastBlockStartAtConsumedTotal || 0) || 0),
    lastBlockQueueLen: Math.max(0, Number(raw.lastBlockQueueLen || 0) || 0),
    failures: {
      count: Math.max(0, Number(f.count || 0) || 0),
      lastAt: Math.max(0, Number(f.lastAt || 0) || 0),
      backoffUntil: Math.max(0, Number(f.backoffUntil || 0) || 0)
    }
  };
}

async function acquireRobeV2FileLock({ retries = 140, delayMs = 35, staleMs = 2 * 60 * 1000 } = {}) {
  for (let i = 0; i < retries; i++) {
    try {
      const fd = fs.openSync(ROBE_V2_QUEUE_LOCK_PATH, 'wx');
      try { fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, ts: Date.now() }), 'utf8'); } catch {}
      return () => {
        try { fs.closeSync(fd); } catch {}
        try { fs.unlinkSync(ROBE_V2_QUEUE_LOCK_PATH); } catch {}
      };
    } catch (e) {
      const code = String(e && e.code || '');
      if (code !== 'EEXIST') throw e;
      try {
        const st = fs.statSync(ROBE_V2_QUEUE_LOCK_PATH);
        if ((Date.now() - Number(st.mtimeMs || 0)) > staleMs) {
          try { fs.unlinkSync(ROBE_V2_QUEUE_LOCK_PATH); } catch {}
        }
      } catch {}
      await sleep(delayMs + Math.floor(Math.random() * 20));
    }
  }
  throw new Error('robe_v2_lock_timeout');
}

async function withRobeV2QueueLock(mutator) {
  const release = await acquireRobeV2FileLock();
  try {
    const current = readRobeV2QueueState();
    const next = await mutator(current);
    const finalState = next && typeof next === 'object' ? next : current;
    finalState.updatedAt = Date.now();
    if (!writeJsonAtomic(ROBE_V2_QUEUE_PATH, finalState)) throw new Error('robe_v2_state_persist_failed');
    return finalState;
  } finally {
    try { release(); } catch {}
  }
}

function calcRobeV2PlanTargetN(cfg) {
  const robeCfg = (cfg && cfg.robe) ? cfg.robe : {};
  const cMin = Math.max(1, Number(robeCfg.cooldownMinMinutes || 25) || 25);
  const cMax = Math.max(cMin, Number(robeCfg.cooldownMaxMinutes || 50) || 50);
  const avgCooldownMin = Math.max(1, (cMin + cMax) / 2);
  const totalProfiles = Math.max(0, loadTotalProfilesCount());
  const perAccount = 1440 / avgCooldownMin;
  const targetN = Math.max(1, Math.ceil(perAccount * totalProfiles));
  return { targetN, totalProfiles, avgCooldownMin };
}

function computeRobeV2Counts({ cities, statsByCity, targetN, tuning } = {}) {
  const cityList = Array.isArray(cities) ? cities.map((c) => String(c || '').trim()).filter(Boolean) : [];
  const n = Math.max(1, Number(targetN || 0) || 1);
  if (!cityList.length) return { ok: false, error: 'no_cities' };
  const t = (tuning && typeof tuning === 'object') ? tuning : {};
  const refs = [];
  const pops = [];
  const rows = cityList.map((city) => {
    const rec = statsByCity && statsByCity[city] ? statsByCity[city] : {};
    const pop = Number(rec && rec.habitantes);
    const ins = Number(rec && rec.insightPercent);
    if (Number.isFinite(pop) && pop > 0) pops.push(pop);
    if (Number.isFinite(ins) && ins > 0) refs.push(ins);
    return {
      city,
      habitantes: Number.isFinite(pop) && pop > 0 ? pop : null,
      insightPercent: Number.isFinite(ins) && ins > 0 ? ins : null,
      motoristas: Number(rec && rec.motoristas || 0) || 0,
      chamados3d: Number(rec && rec.chamados3d || 0) || 0
    };
  });
  const sortedRefs = refs.slice(0).sort((a, b) => a - b);
  const sortedPops = pops.slice(0).sort((a, b) => a - b);
  const refInsight = sortedRefs.length ? sortedRefs[Math.floor(sortedRefs.length / 2)] : 1;
  const popFallback = sortedPops.length ? sortedPops[Math.floor(sortedPops.length / 2)] : 1;
  // Ajuste de justiça (enterprise):
  // - insight é mais importante;
  // - habitantes conta, mas com força reduzida (alpha pequeno);
  // - casos de insight nulo/zero NÃO podem premiar cidade sem motoristas.
  const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
  const alpha = Number.isFinite(Number(t.alpha)) ? clamp(Number(t.alpha), 0, 0.6) : 0.10;
  const beta = Number.isFinite(Number(t.beta)) ? clamp(Number(t.beta), 0.05, 6.0) : 1.0;
  const minBoost = Number.isFinite(Number(t.minBoost)) ? clamp(Number(t.minBoost), 0.01, 2.0) : 0.35;
  const maxBoost = Number.isFinite(Number(t.maxBoost)) ? clamp(Number(t.maxBoost), 1.0, 20.0) : 3.0;
  const noDriversFactor = Number.isFinite(Number(t.noDriversFactor)) ? clamp(Number(t.noDriversFactor), 0, 1) : 0.06;          // penalidade forte: sem motoristas => quase não recebe slots
  const lowDriversMinFactor = Number.isFinite(Number(t.lowDriversMinFactor)) ? clamp(Number(t.lowDriversMinFactor), 0, 1) : 0.22; // piso para "tem motoristas, mas poucos" (penaliza sem zerar)
  const lowDriversGamma = Number.isFinite(Number(t.lowDriversGamma)) ? clamp(Number(t.lowDriversGamma), 0.05, 6.0) : 0.70;       // quão rápido penaliza cidades com poucos motoristas
  const driverBonusGamma = Number.isFinite(Number(t.driverBonusGamma)) ? clamp(Number(t.driverBonusGamma), 0, 2.0) : 0.25;
  const driverBonusCap = Number.isFinite(Number(t.driverBonusCap)) ? clamp(Number(t.driverBonusCap), 1.0, 3.0) : 1.25;
  const minBoostNorm = Math.min(minBoost, maxBoost);
  const maxBoostNorm = Math.max(minBoost, maxBoost);
  const antiStreakPenalty = Number.isFinite(Number(t.antiStreakPenalty)) ? clamp(Number(t.antiStreakPenalty), 0.01, 1) : 0.35;

  // Referência de motoristas: mediana das cidades com motoristas > 0 (robusto a outliers).
  const driversRef = (() => {
    const arr = rows
      .map(r => Number(r && r.motoristas || 0) || 0)
      .filter(x => Number.isFinite(x) && x > 0)
      .sort((a, b) => a - b);
    if (!arr.length) return 1;
    return Math.max(1, arr[Math.floor(arr.length / 2)] || 1);
  })();
  for (const r of rows) {
    const pop = Number.isFinite(r.habitantes) && r.habitantes > 0 ? r.habitantes : popFallback;
    const insVal = Number(r.insightPercent);
    const hasInsight = Number.isFinite(insVal);
    const motoristas = Number(r.motoristas || 0) || 0;
    const hasDrivers = motoristas > 0;

    const capBoostByDrivers = hasDrivers
      ? Math.min(maxBoostNorm, 1 + Math.log1p(motoristas)) // motoristas baixos não podem "bater o teto 3x" com tanta facilidade
      : 1;

    // Boost por insight:
    // - insight > 0 => inverso normal com clamp
    // - insight == 0 => trata como "muito baixo" (boost=maxBoost) sem dividir por zero
    // - insight nulo => neutro (boost=1) para não "inventar" boost por falta de dado
    let boost = 1;
    if (hasInsight && insVal > 0) {
      const raw = Math.pow(refInsight / insVal, beta);
      boost = Math.max(minBoostNorm, Math.min(capBoostByDrivers, raw));
    } else if (hasInsight && insVal <= 0 && hasDrivers) {
      // Guardrail: insight=0 com 1 único motorista tende a "explodir" alocação (fica boost alto demais).
      // Nesses casos, trate como neutro (boost=1) e deixe habitantes+supply resolverem.
      boost = (motoristas <= 1) ? 1 : capBoostByDrivers;
    }

    // Penalidade por baixo supply (enterprise):
    // - sem motoristas => penalidade forte
    // - com motoristas => só penaliza quando está abaixo do "normal" (driversRef); nunca dá bônus > 1 (evita dobrar o efeito do insight).
    let supplyFactor = 1;
    if (!hasDrivers) {
      supplyFactor = noDriversFactor;
    } else {
      const ratio = motoristas / Math.max(1, driversRef);
      const raw = Math.pow(Math.max(0.0001, ratio), lowDriversGamma);
      supplyFactor = Math.max(lowDriversMinFactor, Math.min(1, raw));
    }

    // Bônus por motoristas (opcional):
    // - só dá bônus quando está acima do "normal" (driversRef)
    // - cap para não esmagar insight/habitantes
    let driverBonus = 1;
    if (hasDrivers && driverBonusGamma > 0 && driverBonusCap > 1) {
      const ratio = motoristas / Math.max(1, driversRef);
      if (ratio > 1) {
        driverBonus = Math.min(driverBonusCap, Math.max(1, Math.pow(ratio, driverBonusGamma)));
      }
    }

    r._weight = Math.max(0.0001, Math.pow(Math.max(1, pop), alpha) * boost * supplyFactor * driverBonus);
  }
  const weightSum = rows.reduce((acc, r) => acc + r._weight, 0);
  if (!(weightSum > 0)) return { ok: false, error: 'weights_invalid' };
  let assigned = 0;
  for (const r of rows) {
    const raw = n * (r._weight / weightSum);
    r._raw = raw;
    r._count = Math.floor(raw);
    r._rest = raw - r._count;
    assigned += r._count;
  }
  let missing = n - assigned;
  rows.sort((a, b) => b._rest - a._rest);
  for (let i = 0; i < rows.length && missing > 0; i++, missing--) rows[i]._count += 1;
  rows.sort((a, b) => String(a.city).localeCompare(String(b.city), 'pt-BR'));
  const countsByCity = {};
  for (const r of rows) countsByCity[r.city] = Math.max(0, Number(r._count || 0) || 0);
  return {
    ok: true,
    countsByCity,
    rows: rows.map((r) => ({
      city: r.city,
      habitantes: r.habitantes,
      insightPercent: r.insightPercent,
      motoristas: r.motoristas,
      chamados3d: r.chamados3d,
      weight: Number(r._weight.toFixed(6)),
      count: r._count
    })),
    params: { alpha, beta, minBoost: minBoostNorm, maxBoost: maxBoostNorm, driverBonusGamma, driverBonusCap, antiStreakPenalty, refInsight, popFallback, noDriversFactor, lowDriversMinFactor, lowDriversGamma, driversRef }
  };
}

function buildRobeV2ShuffledQueue(countsByCity, { antiStreakPenalty = 0.35 } = {}) {
  const rem = {};
  const queue = [];
  let total = 0;
  for (const [city, cnt] of Object.entries(countsByCity || {})) {
    const c = Math.max(0, Number(cnt || 0) || 0);
    if (!c) continue;
    rem[city] = c;
    total += c;
  }
  let prev = '';
  while (total > 0) {
    const candidates = Object.keys(rem).filter((c) => rem[c] > 0);
    if (!candidates.length) break;
    let sum = 0;
    const weighted = candidates.map((city) => {
      const base = rem[city];
      const penalty = (city === prev && candidates.length > 1) ? Math.max(0.01, Math.min(1, Number(antiStreakPenalty) || 0.35)) : 1;
      const w = Math.max(0.0001, base * penalty);
      sum += w;
      return { city, w };
    });
    let pick = Math.random() * sum;
    let chosen = weighted[weighted.length - 1].city;
    for (const row of weighted) {
      pick -= row.w;
      if (pick <= 0) {
        chosen = row.city;
        break;
      }
    }
    queue.push(chosen);
    rem[chosen] -= 1;
    total -= 1;
    prev = chosen;
  }
  return queue;
}

function buildRobeV2ShuffledQueueWithBoost(baseCounts, boostCounts, { antiStreakPenalty = 0.35 } = {}) {
  const rem = {};
  let total = 0;
  const names = new Set([
    ...Object.keys(baseCounts || {}),
    ...Object.keys(boostCounts || {})
  ]);
  for (const city of names) {
    const base = Math.max(0, Number(baseCounts && baseCounts[city] || 0) || 0);
    const boost = Math.max(0, Number(boostCounts && boostCounts[city] || 0) || 0);
    if (!base && !boost) continue;
    rem[city] = { base, boost };
    total += base + boost;
  }
  const queue = [];
  let prev = '';
  while (total > 0) {
    const candidates = [];
    for (const city of Object.keys(rem)) {
      if (rem[city].base > 0) candidates.push({ city, boost: false, n: rem[city].base });
      if (rem[city].boost > 0) candidates.push({ city, boost: true, n: rem[city].boost });
    }
    if (!candidates.length) break;
    const hasOtherCity = candidates.some((row) => row.city !== prev);
    let sum = 0;
    const weighted = candidates.map((row) => {
      const penalty = (row.city === prev && hasOtherCity)
        ? Math.max(0.01, Math.min(1, Number(antiStreakPenalty) || 0.35))
        : 1;
      const w = Math.max(0.0001, row.n * penalty);
      sum += w;
      return { ...row, w };
    });
    let pick = Math.random() * sum;
    let chosen = weighted[weighted.length - 1];
    for (const row of weighted) {
      pick -= row.w;
      if (pick <= 0) {
        chosen = row;
        break;
      }
    }
    queue.push(chosen.boost ? { city: chosen.city, boost: true } : chosen.city);
    if (chosen.boost) rem[chosen.city].boost -= 1;
    else rem[chosen.city].base -= 1;
    total -= 1;
    prev = chosen.city;
  }
  return queue;
}

/**
 * Aloca L postagens em P/M/G com pesos efetivos (fixo 40/30/30).
 * Largest remainder; desempate P > M > G.
 * Gabarito: cenários A–G do plano Robe V3 PMG.
 */
function allocatePmgSlots(L, pmg) {
  const target = Math.max(0, Math.floor(Number(L || 0) || 0));
  const p = Math.max(0, Number(pmg && pmg.p || 0) || 0);
  const m = Math.max(0, Number(pmg && pmg.m || 0) || 0);
  const g = Math.max(0, Number(pmg && pmg.g || 0) || 0);
  const fixo = Math.max(0, Number(pmg && pmg.fixo || 0) || 0);
  let wP = p + (fixo * 0.40);
  let wM = m + (fixo * 0.30);
  let wG = g + (fixo * 0.30);
  let W = wP + wM + wG;
  if (!(W > 0)) {
    wP = 0.40;
    wM = 0.30;
    wG = 0.30;
    W = 1;
  }
  if (target <= 0) {
    return {
      ok: true,
      nP: 0, nM: 0, nG: 0,
      weights: { wP, wM, wG, W },
      pmg: { p, m, g, fixo }
    };
  }
  const rawP = target * wP / W;
  const rawM = target * wM / W;
  const rawG = target * wG / W;
  let nP = Math.floor(rawP);
  let nM = Math.floor(rawM);
  let nG = Math.floor(rawG);
  let resto = target - (nP + nM + nG);
  const fracs = [
    { size: 'P', frac: rawP - nP },
    { size: 'M', frac: rawM - nM },
    { size: 'G', frac: rawG - nG }
  ].sort((a, b) => {
    if (b.frac !== a.frac) return b.frac - a.frac;
    const ord = { P: 0, M: 1, G: 2 };
    return ord[a.size] - ord[b.size];
  });
  for (let i = 0; i < resto; i++) {
    const s = fracs[i % fracs.length].size;
    if (s === 'P') nP += 1;
    else if (s === 'M') nM += 1;
    else nG += 1;
  }
  return {
    ok: true,
    nP, nM, nG,
    weights: { wP, wM, wG, W },
    pmg: { p, m, g, fixo }
  };
}

function buildRobeV3ShuffledQueue(slotsByCity, { antiStreakPenalty = 0.35 } = {}) {
  // slotsByCity: { city: { P, M, G, boostP, boostM, boostG } }
  const rem = {};
  let total = 0;
  for (const [city, sizes] of Object.entries(slotsByCity || {})) {
    const piles = [
      { size: 'P', boost: false, n: Math.max(0, Number(sizes && sizes.P || 0) || 0) },
      { size: 'M', boost: false, n: Math.max(0, Number(sizes && sizes.M || 0) || 0) },
      { size: 'G', boost: false, n: Math.max(0, Number(sizes && sizes.G || 0) || 0) },
      { size: 'P', boost: true, n: Math.max(0, Number(sizes && sizes.boostP || 0) || 0) },
      { size: 'M', boost: true, n: Math.max(0, Number(sizes && sizes.boostM || 0) || 0) },
      { size: 'G', boost: true, n: Math.max(0, Number(sizes && sizes.boostG || 0) || 0) }
    ].filter((row) => row.n > 0);
    const cityTotal = piles.reduce((acc, row) => acc + row.n, 0);
    if (!cityTotal) continue;
    rem[city] = { piles, total: cityTotal };
    total += cityTotal;
  }
  const queue = [];
  let prevCity = '';
  let prevSize = '';
  while (total > 0) {
    const cities = Object.keys(rem).filter((c) => rem[c].total > 0);
    if (!cities.length) break;
    let sumCity = 0;
    const weightedCities = cities.map((city) => {
      const base = rem[city].total;
      const penalty = (city === prevCity && cities.length > 1)
        ? Math.max(0.01, Math.min(1, Number(antiStreakPenalty) || 0.35))
        : 1;
      const w = Math.max(0.0001, base * penalty);
      sumCity += w;
      return { city, w };
    });
    let pickC = Math.random() * sumCity;
    let chosenCity = weightedCities[weightedCities.length - 1].city;
    for (const row of weightedCities) {
      pickC -= row.w;
      if (pickC <= 0) {
        chosenCity = row.city;
        break;
      }
    }
    const bucket = rem[chosenCity];
    const sizeCandidates = bucket.piles.filter((row) => row.n > 0);
    let sumSize = 0;
    const weightedSizes = sizeCandidates.map((row) => {
      const penalty = (chosenCity === prevCity && row.size === prevSize && sizeCandidates.length > 1) ? 0.55 : 1;
      const w = Math.max(0.0001, row.n * penalty);
      sumSize += w;
      return { row, w };
    });
    let pickS = Math.random() * sumSize;
    let chosen = weightedSizes[weightedSizes.length - 1].row;
    for (const row of weightedSizes) {
      pickS -= row.w;
      if (pickS <= 0) {
        chosen = row.row;
        break;
      }
    }
    const item = { city: chosenCity, size: chosen.size };
    if (chosen.boost) item.boost = true;
    queue.push(item);
    chosen.n -= 1;
    bucket.total -= 1;
    total -= 1;
    prevCity = chosenCity;
    prevSize = chosen.size;
  }
  return queue;
}

function allocateWeightedCounts(total, weightedRows) {
  const target = Math.max(0, Math.floor(Number(total || 0) || 0));
  const rows = (Array.isArray(weightedRows) ? weightedRows : [])
    .map((row, idx) => ({
      key: String(row && row.key || '').trim(),
      weight: Math.max(0, Number(row && row.weight || 0) || 0),
      idx
    }))
    .filter((row) => row.key && row.weight > 0);
  const out = {};
  for (const row of rows) out[row.key] = 0;
  if (!target || !rows.length) return out;
  const totalWeight = rows.reduce((acc, row) => acc + row.weight, 0);
  if (!(totalWeight > 0)) return out;
  let assigned = 0;
  const fractions = [];
  for (const row of rows) {
    const raw = target * (row.weight / totalWeight);
    const base = Math.floor(raw);
    out[row.key] = base;
    assigned += base;
    fractions.push({ key: row.key, frac: raw - base, idx: row.idx });
  }
  let rest = target - assigned;
  fractions.sort((a, b) => {
    if (b.frac !== a.frac) return b.frac - a.frac;
    return a.idx - b.idx;
  });
  for (let i = 0; i < fractions.length && rest > 0; i++, rest--) {
    out[fractions[i].key] = Math.max(0, Number(out[fractions[i].key] || 0) || 0) + 1;
  }
  return out;
}

function createEmptyPmgCounters() {
  return { p: 0, m: 0, g: 0, fixo: 0 };
}

function accumulatePmgFromCoverage(target, row) {
  if (!target || typeof target !== 'object') return target;
  const hasP = !!(row && row.p);
  const hasM = !!(row && row.m);
  const hasG = !!(row && row.g);
  if (hasP) target.p += 1;
  if (hasM) target.m += 1;
  if (hasG) target.g += 1;
  if (!hasP && !hasM && !hasG) target.fixo += 1;
  return target;
}

function buildCityFallbackV4Plan({ city, target, cityPmg, reason = 'city_fallback', directedPercent = 90, exactPercent = 50 } = {}) {
  const alloc = allocatePmgSlots(target, cityPmg);
  const slotBuckets = [];
  for (const [size, count] of [['P', alloc.nP], ['M', alloc.nM], ['G', alloc.nG]]) {
    const n = Math.max(0, Number(count || 0) || 0);
    if (!n) continue;
    slotBuckets.push({
      count: n,
      slot: {
        city,
        size,
        scope: 'city_fallback',
        neighborhoodId: null,
        neighborhoodName: null
      }
    });
  }
  return {
    ok: true,
    mode: 'city_fallback',
    reason,
    slotBuckets,
    universalLocations: [],
    summary: {
      mode: 'city_fallback',
      reason,
      target: Math.max(0, Number(target || 0) || 0),
      directedPercent: Math.max(0, Math.min(100, Math.floor(Number(directedPercent || 0) || 0))),
      exactPercent: Math.max(0, Math.min(100, Math.floor(Number(exactPercent || 0) || 0))),
      neighborhoodsCount: 0,
      coveredNeighborhoodsCount: 0,
      coveredExactNeighborhoodsCount: 0,
      coveredFallbackNeighborhoodsCount: 0,
      mappedNeighborhoodsCount: 0,
      emptyNeighborhoodsCount: 0,
      directedTarget: 0,
      directedExactTarget: 0,
      directedFallbackTarget: 0,
      universalTarget: 0,
      remainingCityLocationsCount: 0,
      universalLocationsCount: 0,
      neighborhoods: []
    }
  };
}

function buildRobeV4CityPlan({ city, target, statsEntry, countryId, directedPercent = 90, exactPercent = 90 } = {}) {
  const targetN = Math.max(0, Math.floor(Number(target || 0) || 0));
  const directedPercentClamped = Math.max(0, Math.min(100, Math.floor(Number(directedPercent || 0) || 0)));
  const exactPercentClamped = Math.max(0, Math.min(100, Math.floor(Number(exactPercent || 0) || 0)));
  const cityPmg = (statsEntry && statsEntry.pmg && typeof statsEntry.pmg === 'object')
    ? statsEntry.pmg
    : { p: 0, m: 0, g: 0, fixo: Math.max(0, Number(statsEntry && statsEntry.motoristas || 0) || 0) };
  if (targetN <= 0) {
    return {
      ok: true,
      mode: 'empty',
      reason: 'target_zero',
      slotBuckets: [],
      universalLocations: [],
      summary: {
        mode: 'empty',
        reason: 'target_zero',
        target: 0,
        directedPercent: directedPercentClamped,
        exactPercent: exactPercentClamped,
        neighborhoodsCount: 0,
        coveredNeighborhoodsCount: 0,
        coveredExactNeighborhoodsCount: 0,
        coveredFallbackNeighborhoodsCount: 0,
        mappedNeighborhoodsCount: 0,
        emptyNeighborhoodsCount: 0,
        directedTarget: 0,
        directedExactTarget: 0,
        directedFallbackTarget: 0,
        universalTarget: 0,
        remainingCityLocationsCount: 0,
        universalLocationsCount: 0,
        neighborhoods: []
      }
    };
  }
  let catalog = null;
  const geoMod = require('./countryGeo.js');
  const normalizeNeighborhoodId = (geoMod && typeof geoMod.normalizeNeighborhoodId === 'function')
    ? geoMod.normalizeNeighborhoodId
    : ((value) => String(value || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, ''));
  try {
    catalog = geoMod.getLocationCatalogEntry(city, { countryId });
  } catch {
    catalog = null;
  }
  const cityLocations = Array.isArray(catalog && catalog.locations) ? catalog.locations.slice() : [];
  const neighborhoods = Array.isArray(catalog && catalog.neighborhoods)
    ? catalog.neighborhoods
        .map((row) => ({
          id: normalizeNeighborhoodId(row && row.id || row && row.name || ''),
          name: String(row && row.name || row && row.nome || '').trim(),
          locations: Array.isArray(row && row.locations) ? row.locations.slice() : []
        }))
        .filter((row) => row.id && row.name)
    : [];
  const mappedNeighborhoods = neighborhoods.filter((row) => row.locations.length > 0);
  const mappedNeighborhoodsCount = mappedNeighborhoods.length;
  const emptyNeighborhoodsCount = Math.max(0, neighborhoods.length - mappedNeighborhoodsCount);
  if (!cityLocations.length || !neighborhoods.length) {
    return buildCityFallbackV4Plan({
      city,
      target: targetN,
      cityPmg,
      reason: !cityLocations.length ? 'no_city_locations' : 'no_neighborhoods',
      directedPercent: directedPercentClamped,
      exactPercent: exactPercentClamped
    });
  }

  const byNeighborhoodId = new Map(neighborhoods.map((row) => [row.id, row]));
  const mappedByNeighborhoodId = new Map(mappedNeighborhoods.map((row) => [row.id, row]));
  const coverageRows = Array.isArray(statsEntry && statsEntry.coverage) ? statsEntry.coverage : [];
  const exactNeighborhoodWeights = new Map();
  const exactNeighborhoodPmg = new Map();
  const fallbackNeighborhoodWeights = new Map();
  const fallbackNeighborhoodPmg = new Map();
  const fallbackPmg = createEmptyPmgCounters();
  let fallbackWeightTotal = 0;
  for (const raw of coverageRows) {
    const mode = String(raw && raw.coverage_mode || '').trim().toLowerCase() === 'selected' ? 'selected' : 'all';
    const wanted = mode === 'selected'
      ? (Array.isArray(raw && raw.coverage_neighborhood_ids) ? raw.coverage_neighborhood_ids : [])
      : neighborhoods.map((row) => row.id);
    const ids = Array.from(new Set(
      wanted
        .map((row) => normalizeNeighborhoodId(row))
        .filter((row) => row && byNeighborhoodId.has(row))
    ));
    if (!ids.length) continue;
    for (const id of ids) {
      if (mappedByNeighborhoodId.has(id)) {
        exactNeighborhoodWeights.set(id, Math.max(0, Number(exactNeighborhoodWeights.get(id) || 0) || 0) + 1);
        if (!exactNeighborhoodPmg.has(id)) exactNeighborhoodPmg.set(id, createEmptyPmgCounters());
        accumulatePmgFromCoverage(exactNeighborhoodPmg.get(id), raw);
      } else {
        fallbackNeighborhoodWeights.set(id, Math.max(0, Number(fallbackNeighborhoodWeights.get(id) || 0) || 0) + 1);
        if (!fallbackNeighborhoodPmg.has(id)) fallbackNeighborhoodPmg.set(id, createEmptyPmgCounters());
        accumulatePmgFromCoverage(fallbackNeighborhoodPmg.get(id), raw);
        fallbackWeightTotal += 1;
        accumulatePmgFromCoverage(fallbackPmg, raw);
      }
    }
  }
  const coveredExactNeighborhoods = mappedNeighborhoods.filter((row) => Math.max(0, Number(exactNeighborhoodWeights.get(row.id) || 0) || 0) > 0);
  const coveredFallbackNeighborhoods = neighborhoods.filter((row) => Math.max(0, Number(fallbackNeighborhoodWeights.get(row.id) || 0) || 0) > 0);
  const coveredNeighborhoodsCount = coveredExactNeighborhoods.length + coveredFallbackNeighborhoods.length;
  if (!coveredNeighborhoodsCount) {
    return buildCityFallbackV4Plan({
      city,
      target: targetN,
      cityPmg,
      reason: 'no_valid_coverage',
      directedPercent: directedPercentClamped,
      exactPercent: exactPercentClamped
    });
  }

  const reservedNeighborhoodIds = new Set(
    coveredExactNeighborhoods.concat(coveredFallbackNeighborhoods).map((row) => row.id)
  );
  const reservedLocationKeys = new Set();
  for (const id of reservedNeighborhoodIds) {
    const reserved = byNeighborhoodId.get(id);
    if (!reserved) continue;
    for (const loc of reserved.locations) {
      const key = cityNormKey(loc);
      if (key) reservedLocationKeys.add(key);
    }
  }
  const outsideNeighborhoods = neighborhoods
    .filter((row) => !reservedNeighborhoodIds.has(row.id))
    .map((row) => ({
      id: row.id,
      name: row.name,
      locations: row.locations.filter((loc) => {
        const key = cityNormKey(loc);
        return !!key && !reservedLocationKeys.has(key);
      })
    }))
    .filter((row) => row.locations.length > 0);
  const spilloverLocations = [];
  const spilloverSeen = new Set();
  for (const row of outsideNeighborhoods) {
    for (const loc of row.locations) {
      const key = cityNormKey(loc);
      if (!key || spilloverSeen.has(key)) continue;
      spilloverSeen.add(key);
      spilloverLocations.push(loc);
    }
  }
  const universalLocations = spilloverLocations.slice();
  const directedFallbackLocations = spilloverLocations.slice();
  let directedTarget = targetN;
  let universalTarget = 0;
  if (outsideNeighborhoods.length > 0) {
    if (directedPercentClamped <= 0) {
      directedTarget = 0;
      universalTarget = targetN;
    } else if (directedPercentClamped >= 100) {
      directedTarget = targetN;
      universalTarget = 0;
    } else {
      const split = allocateWeightedCounts(targetN, [
        { key: 'directed', weight: directedPercentClamped / 100 },
        { key: 'universal', weight: (100 - directedPercentClamped) / 100 }
      ]);
      directedTarget = Math.max(0, Number(split.directed || 0) || 0);
      universalTarget = Math.max(0, Number(split.universal || 0) || 0);
    }
  }

  const hasExactNeighborhoods = coveredExactNeighborhoods.length > 0;
  const hasDirectedFallback = fallbackWeightTotal > 0 && outsideNeighborhoods.length > 0;
  let directedExactTarget = directedTarget;
  let directedFallbackTarget = 0;
  if (!hasExactNeighborhoods) {
    directedExactTarget = 0;
    directedFallbackTarget = directedTarget;
  } else if (!hasDirectedFallback) {
    directedExactTarget = directedTarget;
    directedFallbackTarget = 0;
  } else if (exactPercentClamped <= 0) {
    directedExactTarget = 0;
    directedFallbackTarget = directedTarget;
  } else if (exactPercentClamped >= 100) {
    directedExactTarget = directedTarget;
    directedFallbackTarget = 0;
  } else {
    const split = allocateWeightedCounts(directedTarget, [
      { key: 'exact', weight: exactPercentClamped / 100 },
      { key: 'fallback', weight: (100 - exactPercentClamped) / 100 }
    ]);
    directedExactTarget = Math.max(0, Number(split.exact || 0) || 0);
    directedFallbackTarget = Math.max(0, Number(split.fallback || 0) || 0);
  }
  if (!hasExactNeighborhoods && hasDirectedFallback) {
    directedFallbackTarget = directedTarget;
  }
  if (!hasDirectedFallback && hasExactNeighborhoods) {
    directedExactTarget = directedTarget;
  }

  const directedCounts = allocateWeightedCounts(
    directedExactTarget,
    coveredExactNeighborhoods.map((row) => ({
      key: row.id,
      weight: Math.max(0, Number(exactNeighborhoodWeights.get(row.id) || 0) || 0)
    }))
  );
  const slotBuckets = [];
  const neighborhoodSummaries = [];
  for (const row of coveredExactNeighborhoods) {
    const countForNeighborhood = Math.max(0, Number(directedCounts[row.id] || 0) || 0);
    const pmg = exactNeighborhoodPmg.get(row.id) || createEmptyPmgCounters();
    const alloc = allocatePmgSlots(countForNeighborhood, pmg);
    neighborhoodSummaries.push({
      id: row.id,
      name: row.name,
      weight: Math.max(0, Number(exactNeighborhoodWeights.get(row.id) || 0) || 0),
      locationsCount: row.locations.length,
      count: countForNeighborhood,
      slots: { P: alloc.nP, M: alloc.nM, G: alloc.nG },
      pmg: { ...pmg },
      usesFallbackPool: false
    });
    for (const [size, count] of [['P', alloc.nP], ['M', alloc.nM], ['G', alloc.nG]]) {
      const n = Math.max(0, Number(count || 0) || 0);
      if (!n) continue;
      slotBuckets.push({
        count: n,
        slot: {
          city,
          size,
          scope: 'directed',
          neighborhoodId: row.id,
          neighborhoodName: row.name
        }
      });
    }
  }

  for (const row of coveredFallbackNeighborhoods) {
    neighborhoodSummaries.push({
      id: row.id,
      name: row.name,
      weight: Math.max(0, Number(fallbackNeighborhoodWeights.get(row.id) || 0) || 0),
      locationsCount: 0,
      count: 0,
      slots: { P: 0, M: 0, G: 0 },
      pmg: { ...fallbackPmg },
      usesFallbackPool: false
    });
  }

  if (directedFallbackTarget > 0 && outsideNeighborhoods.length > 0) {
    const fallbackCounts = allocateWeightedCounts(
      directedFallbackTarget,
      outsideNeighborhoods.map((row) => ({
        key: row.id,
        weight: row.locations.length
      }))
    );
    for (const row of outsideNeighborhoods) {
      const countForNeighborhood = Math.max(0, Number(fallbackCounts[row.id] || 0) || 0);
      if (!countForNeighborhood) continue;
      const fallbackAlloc = allocatePmgSlots(countForNeighborhood, cityPmg);
      neighborhoodSummaries.push({
        id: row.id,
        name: row.name,
        weight: row.locations.length,
        locationsCount: row.locations.length,
        count: countForNeighborhood,
        slots: { P: fallbackAlloc.nP, M: fallbackAlloc.nM, G: fallbackAlloc.nG },
        pmg: { ...cityPmg },
        usesFallbackPool: true,
        spillover: 'fallback'
      });
      for (const [size, count] of [['P', fallbackAlloc.nP], ['M', fallbackAlloc.nM], ['G', fallbackAlloc.nG]]) {
        const n = Math.max(0, Number(count || 0) || 0);
        if (!n) continue;
        slotBuckets.push({
          count: n,
          slot: {
            city,
            size,
            scope: 'directed',
            neighborhoodId: row.id,
            neighborhoodName: `[fallback cidade] ${row.name}`,
            locationPool: row.locations.slice()
          }
        });
      }
    }
  }

  if (universalTarget > 0 && outsideNeighborhoods.length > 0) {
    const universalCounts = allocateWeightedCounts(
      universalTarget,
      outsideNeighborhoods.map((row) => ({
        key: row.id,
        weight: row.locations.length
      }))
    );
    for (const row of outsideNeighborhoods) {
      const countForNeighborhood = Math.max(0, Number(universalCounts[row.id] || 0) || 0);
      if (!countForNeighborhood) continue;
      const universalAlloc = allocatePmgSlots(countForNeighborhood, cityPmg);
      neighborhoodSummaries.push({
        id: row.id,
        name: row.name,
        weight: row.locations.length,
        locationsCount: row.locations.length,
        count: countForNeighborhood,
        slots: { P: universalAlloc.nP, M: universalAlloc.nM, G: universalAlloc.nG },
        pmg: { ...cityPmg },
        usesFallbackPool: false,
        spillover: 'universal'
      });
      for (const [size, count] of [['P', universalAlloc.nP], ['M', universalAlloc.nM], ['G', universalAlloc.nG]]) {
        const n = Math.max(0, Number(count || 0) || 0);
        if (!n) continue;
        slotBuckets.push({
          count: n,
          slot: {
            city,
            size,
            scope: 'universal',
            neighborhoodId: row.id,
            neighborhoodName: row.name,
            locationPool: row.locations.slice()
          }
        });
      }
    }
  } else if (universalTarget > 0) {
    const universalAlloc = allocatePmgSlots(universalTarget, cityPmg);
    for (const [size, count] of [['P', universalAlloc.nP], ['M', universalAlloc.nM], ['G', universalAlloc.nG]]) {
      const n = Math.max(0, Number(count || 0) || 0);
      if (!n) continue;
      slotBuckets.push({
        count: n,
        slot: {
          city,
          size,
          scope: 'universal',
          neighborhoodId: null,
          neighborhoodName: null,
          locationPool: universalLocations.slice()
        }
      });
    }
  }

  if (!slotBuckets.length) {
    return buildCityFallbackV4Plan({
      city,
      target: targetN,
      cityPmg,
      reason: 'empty_v4_slots',
      directedPercent: directedPercentClamped,
      exactPercent: exactPercentClamped
    });
  }

  const summaryReason = (() => {
    if (universalTarget > 0 && directedFallbackTarget > 0 && directedExactTarget > 0) return 'mixed_exact_fallback_universal';
    if (universalTarget > 0 && directedFallbackTarget > 0) return 'fallback_and_universal';
    if (universalTarget > 0) return 'mixed_city_universal';
    if (directedFallbackTarget > 0 && directedExactTarget > 0) return 'mixed_exact_fallback';
    if (directedFallbackTarget > 0) return 'fallback_only';
    return 'fully_directed';
  })();

  return {
    ok: true,
    mode: 'v4_bairros',
    reason: summaryReason,
    slotBuckets,
    universalLocations,
    summary: {
      mode: 'v4_bairros',
      reason: summaryReason,
      target: targetN,
      directedPercent: directedPercentClamped,
      exactPercent: exactPercentClamped,
      neighborhoodsCount: neighborhoods.length,
      coveredNeighborhoodsCount,
      coveredExactNeighborhoodsCount: coveredExactNeighborhoods.length,
      coveredFallbackNeighborhoodsCount: coveredFallbackNeighborhoods.length,
      mappedNeighborhoodsCount,
      emptyNeighborhoodsCount,
      directedTarget,
      directedExactTarget,
      directedFallbackTarget,
      universalTarget,
      remainingCityLocationsCount: spilloverLocations.length,
      universalLocationsCount: universalLocations.length,
      neighborhoods: neighborhoodSummaries
    }
  };
}

function buildRobeV4ShuffledQueue(slotBuckets, { antiStreakPenalty = 0.35 } = {}) {
  const rem = [];
  let total = 0;
  for (const raw of (Array.isArray(slotBuckets) ? slotBuckets : [])) {
    const count = Math.max(0, Number(raw && raw.count || 0) || 0);
    const slot = raw && raw.slot && typeof raw.slot === 'object' ? raw.slot : null;
    if (!count || !slot || !slot.city) continue;
    rem.push({
      remaining: count,
      slot: {
        city: String(slot.city || '').trim(),
        size: String(slot.size || '').trim().toUpperCase() || null,
        scope: String(slot.scope || '').trim() || null,
        neighborhoodId: String(slot.neighborhoodId || '').trim() || null,
        neighborhoodName: String(slot.neighborhoodName || '').trim() || null,
        locationPool: Array.isArray(slot.locationPool) ? slot.locationPool.slice() : null
      }
    });
    if (slot.boost === true) rem[rem.length - 1].slot.boost = true;
    total += count;
  }
  const queue = [];
  let prevCity = '';
  let prevScope = '';
  let prevSize = '';
  while (total > 0) {
    const live = rem.filter((row) => row.remaining > 0);
    if (!live.length) break;
    const hasOtherCity = live.some((row) => row.slot.city !== prevCity);
    let sum = 0;
    const weighted = live.map((row) => {
      let w = Math.max(0.0001, Number(row.remaining || 0) || 0);
      const scopeKey = `${row.slot.scope || ''}:${row.slot.neighborhoodId || ''}`;
      const hasOtherScope = live.some((other) => (`${other.slot.scope || ''}:${other.slot.neighborhoodId || ''}`) !== scopeKey);
      const hasOtherSizeInSameScope = live.some((other) => {
        if (other === row) return false;
        return other.slot.city === row.slot.city
          && String(other.slot.scope || '') === String(row.slot.scope || '')
          && String(other.slot.neighborhoodId || '') === String(row.slot.neighborhoodId || '')
          && String(other.slot.size || '') !== String(row.slot.size || '');
      });
      if (row.slot.city === prevCity && hasOtherCity) {
        w *= Math.max(0.01, Math.min(1, Number(antiStreakPenalty) || 0.35));
      }
      if (row.slot.city === prevCity && scopeKey === prevScope && hasOtherScope) {
        w *= 0.72;
      }
      if (row.slot.city === prevCity && scopeKey === prevScope && String(row.slot.size || '') === prevSize && hasOtherSizeInSameScope) {
        w *= 0.55;
      }
      w = Math.max(0.0001, w);
      sum += w;
      return { row, w };
    });
    let pick = Math.random() * sum;
    let chosen = weighted[weighted.length - 1].row;
    for (const row of weighted) {
      pick -= row.w;
      if (pick <= 0) {
        chosen = row.row;
        break;
      }
    }
    queue.push({ ...chosen.slot });
    chosen.remaining -= 1;
    total -= 1;
    prevCity = chosen.slot.city;
    prevScope = `${chosen.slot.scope || ''}:${chosen.slot.neighborhoodId || ''}`;
    prevSize = String(chosen.slot.size || '');
  }
  return queue;
}

async function fetchRobeV2CityStatsFromCT(cities, { windowDays = 3, country = '', includeCoverage = false } = {}) {
  const ct = resolveCtSecretConfig();
  if (!ct.ok) return { ok: false, error: ct.error || 'ct_config_missing' };
  const hostId = readHostIdSafe();
  const canonicalBase = 'https://api.convenientetecnologia.com';
  const postStats = async (base) => {
    const Aborter = global.AbortController || require('node-abort-controller');
    const ac = new Aborter();
    const timeout = setTimeout(() => { try { ac.abort(); } catch {} }, 10000);
    try {
      const resp = await fetch(`${base}/api/robe/v2/city_stats_secret`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(ct.secret ? { 'X-Log-Secret': ct.secret } : {})
        },
        body: JSON.stringify({
          hostId,
          country,
          includeCoverage: includeCoverage === true,
          windowDays: Math.max(1, Math.min(10, Math.floor(Number(windowDays || 3) || 3))),
          cities
        }),
        signal: ac.signal
      });
      const j = await resp.json().catch(() => null);
      if (!j || j.ok !== true) {
        return { ok: false, error: (j && j.error) ? String(j.error) : `http_${resp.status}` };
      }
      return {
        ok: true,
        statsByCity: j.statsByCity || {},
        statsByCityBase: (j.statsByCityBase && typeof j.statsByCityBase === 'object') ? j.statsByCityBase : (j.statsByCity || {}),
        boostSig: j.boostSig != null ? String(j.boostSig) : '',
        requestId: j.requestId || null,
        missingCities: Array.isArray(j.missingCities) ? j.missingCities : [],
        country: j.country || country || ''
      };
    } finally {
      clearTimeout(timeout);
    }
  };
  try {
    const primary = await postStats(ct.base);
    if (primary.ok) return primary;
    // Auto-repair operacional: hosts com ctBaseUrl legado podem cair em 404.
    // Faz retry único no domínio canônico sem depender de ação manual.
    if (/^http_404$/i.test(String(primary.error || '')) && String(ct.base).toLowerCase() !== canonicalBase) {
      const fallback = await postStats(canonicalBase);
      if (fallback.ok) return fallback;
      return { ok: false, error: `primary_${primary.error};fallback_${fallback.error}` };
    }
    return primary;
  } catch (e) {
    return { ok: false, error: (e && e.message) || String(e) };
  }
}

async function generateRobeV2QueueBlock({ reason = 'scheduled' } = {}) {
  const cfg = serverConfig.readServerConfigEffective();
  const robeCfg = (cfg && cfg.robe) ? cfg.robe : {};
  const countryId = getRobeQueueCountryId(cfg);
  const workMode = String(robeCfg.workMode || 'v1').trim().toLowerCase();
  const isV3 = workMode === 'v3_pmg';
  const isV4 = workMode === 'v4_bairros' || workMode === 'v5_accounts';
  const v4NeighborhoodDirectedPercent = Math.max(
    0,
    Math.min(100, Math.floor(Number(robeCfg.v4NeighborhoodDirectedPercent != null ? robeCfg.v4NeighborhoodDirectedPercent : 90) || 90))
  );
  const v4ExactNeighborhoodPercent = Math.max(
    0,
    Math.min(100, Math.floor(Number(robeCfg.v4ExactNeighborhoodPercent != null ? robeCfg.v4ExactNeighborhoodPercent : 90) || 90))
  );
  const v4ConfigSigExtra = isV4 ? { v4NeighborhoodDirectedPercent, v4ExactNeighborhoodPercent } : {};
  if (isV3 || isV4) {
    try {
      if (fotos && typeof fotos.ensurePmgDirs === 'function') fotos.ensurePmgDirs();
    } catch {}
  }
  const tuning = (robeCfg && robeCfg.v2Tuning && typeof robeCfg.v2Tuning === 'object') ? robeCfg.v2Tuning : {};
  const cities = normalizeCityList(cfg && cfg.robe && cfg.robe.cidadesExtrasGlobais);
  if (!cities.length) return { ok: false, error: 'robe_v2_no_global_cities' };
  const plan = calcRobeV2PlanTargetN(cfg);
  if(workMode==='v5_accounts'){plan.totalProfiles=(await require('./robeV5').roster()).length;plan.targetN=Math.max(cities.length,Math.ceil(1440/plan.avgCooldownMin*plan.totalProfiles));}
  const stats = await fetchRobeV2CityStatsFromCT(cities, {
    windowDays: tuning.statsWindowDays || 3,
    country: countryId,
    includeCoverage: isV4
  });
  if (!stats.ok) return { ok: false, error: `stats_fetch_failed:${stats.error}` };
  // IMPORTANTE: missingCities no CT significa "sem grupo/motoristas", não "cidade inválida".
  const statsByCity = (stats && stats.statsByCity && typeof stats.statsByCity === 'object') ? stats.statsByCity : {};
  let keyed = 0;
  let signal = 0;
  for (const city of cities) {
    const rec = statsByCity && statsByCity[city] ? statsByCity[city] : null;
    if (rec) keyed += 1;
    const hab = rec ? Number(rec.habitantes) : NaN;
    const mot = rec ? Number(rec.motoristas) : NaN;
    const ins = rec ? ((rec.insightPercent == null) ? null : Number(rec.insightPercent)) : null;
    const hasPop = Number.isFinite(hab) && hab > 0;
    const hasDrivers = Number.isFinite(mot) && mot > 0;
    const hasInsight = (ins != null) && Number.isFinite(ins) && ins > 0;
    if (hasPop || hasDrivers || hasInsight) signal += 1;
  }
  const degradedReasons = [];
  if (keyed === 0) degradedReasons.push('missing_keys_fallback');
  if (signal === 0) degradedReasons.push('no_signal_fallback');
  const degradedReason = degradedReasons.join('+') || null;
  let calc = computeRobeV2Counts({ cities, statsByCity: statsByCity, targetN: plan.targetN, tuning });
  if(workMode==='v5_accounts')calc=require('./robeV5').ensureCitySlots(calc);
  if (!calc.ok) return { ok: false, error: calc.error || 'counts_calc_failed' };
  const statsByCityBase = (stats && stats.statsByCityBase && typeof stats.statsByCityBase === 'object')
    ? stats.statsByCityBase
    : statsByCity;
  let calcBase = computeRobeV2Counts({ cities, statsByCity: statsByCityBase, targetN: plan.targetN, tuning });
  if(workMode==='v5_accounts')calcBase=require('./robeV5').ensureCitySlots(calcBase);
  if (!calcBase.ok) return { ok: false, error: calcBase.error || 'counts_base_failed' };
  const boostDeltaForCity = (city) => {
    const effN = Math.max(0, Number(calc.countsByCity && calc.countsByCity[city] || 0) || 0);
    const baseN = Math.max(0, Number(calcBase.countsByCity && calcBase.countsByCity[city] || 0) || 0);
    const st = statsByCity && statsByCity[city] ? statsByCity[city] : null;
    const extra = Math.max(0, Number(st && st.motoristasReforco || 0) || 0);
    if (!(extra > 0)) return 0;
    return Math.min(effN, Math.max(0, effN - baseN));
  };
  const realMotoristasFor = (city, fallback) => {
    const base = statsByCityBase && statsByCityBase[city] ? statsByCityBase[city] : null;
    if (base && Number.isFinite(Number(base.motoristas))) return Math.max(0, Number(base.motoristas || 0) || 0);
    const st = statsByCity && statsByCity[city] ? statsByCity[city] : null;
    const shown = st ? (Number(st.motoristas || 0) || 0) : (Number(fallback || 0) || 0);
    const extra = st ? (Number(st.motoristasReforco || 0) || 0) : 0;
    return Math.max(0, shown - extra);
  };
  const realPmgFor = (city, motoristas) => {
    const base = statsByCityBase && statsByCityBase[city] ? statsByCityBase[city] : null;
    const st = (base && base.pmg && typeof base.pmg === 'object')
      ? base
      : ((statsByCity && statsByCity[city]) ? statsByCity[city] : null);
    if (st && st.pmg && typeof st.pmg === 'object') return st.pmg;
    return { p: 0, m: 0, g: 0, fixo: motoristas };
  };

  let queue = [];
  let rowsOut = Array.isArray(calc.rows) ? calc.rows.slice() : [];
  if (isV3) {
    const slotsByCity = {};
    rowsOut = rowsOut.map((r) => {
      const city = String(r.city || '').trim();
      const L = Math.max(0, Number(r.count || 0) || 0);
      const delta = city ? boostDeltaForCity(city) : 0;
      const Lboost = Math.min(L, delta);
      const Lbase = Math.max(0, L - Lboost);
      const motoristas = realMotoristasFor(city, r.motoristas);
      const pmg = realPmgFor(city, motoristas);
      const allocBase = allocatePmgSlots(Lbase, pmg);
      const allocBoost = allocatePmgSlots(Lboost, pmg);
      if (city && L > 0) {
        slotsByCity[city] = {
          P: allocBase.nP,
          M: allocBase.nM,
          G: allocBase.nG,
          boostP: allocBoost.nP,
          boostM: allocBoost.nM,
          boostG: allocBoost.nG
        };
      }
      return {
        ...r,
        motoristas,
        reforcoSlots: Lboost,
        pmg: {
          p: allocBase.pmg.p,
          m: allocBase.pmg.m,
          g: allocBase.pmg.g,
          fixo: allocBase.pmg.fixo
        },
        slots: {
          P: allocBase.nP + allocBoost.nP,
          M: allocBase.nM + allocBoost.nM,
          G: allocBase.nG + allocBoost.nG
        },
        weights: allocBase.weights
      };
    });
    queue = buildRobeV3ShuffledQueue(slotsByCity, { antiStreakPenalty: tuning.antiStreakPenalty });
  } else if (isV4) {
    const slotBuckets = [];
    rowsOut = rowsOut.map((r) => {
      const city = String(r.city || '').trim();
      const L = Math.max(0, Number(r.count || 0) || 0);
      const delta = city ? boostDeltaForCity(city) : 0;
      const Lboost = Math.min(L, delta);
      const Lbase = Math.max(0, L - Lboost);
      const motoristas = realMotoristasFor(city, r.motoristas);
      const pmg = realPmgFor(city, motoristas);
      const stPlan = (statsByCityBase && statsByCityBase[city]) || (statsByCity && statsByCity[city]) || { motoristas, pmg, coverage: [] };
      const planBase = buildRobeV4CityPlan({
        city,
        target: Lbase,
        statsEntry: stPlan,
        countryId,
        directedPercent: v4NeighborhoodDirectedPercent,
        exactPercent: v4ExactNeighborhoodPercent
      });
      const planBoost = Lboost > 0 ? buildRobeV4CityPlan({
        city,
        target: Lboost,
        statsEntry: stPlan,
        countryId,
        directedPercent: v4NeighborhoodDirectedPercent,
        exactPercent: v4ExactNeighborhoodPercent
      }) : null;
      if (planBase && Array.isArray(planBase.slotBuckets)) slotBuckets.push(...planBase.slotBuckets);
      if (planBoost && Array.isArray(planBoost.slotBuckets)) {
        slotBuckets.push(...planBoost.slotBuckets.map((raw) => ({
          count: raw && raw.count,
          slot: { ...(raw && raw.slot), boost: true }
        })));
      }
      const summary = (planBase && planBase.summary && Number(planBase.summary.target || 0) > 0)
        ? planBase.summary
        : (planBoost && planBoost.summary ? planBoost.summary : null);
      const merged = (planBase && planBase.summary && planBoost && planBoost.summary)
        ? {
            ...summary,
            target: (Number(planBase.summary.target || 0) || 0) + (Number(planBoost.summary.target || 0) || 0),
            directedTarget: (Number(planBase.summary.directedTarget || 0) || 0) + (Number(planBoost.summary.directedTarget || 0) || 0),
            directedExactTarget: (Number(planBase.summary.directedExactTarget || 0) || 0) + (Number(planBoost.summary.directedExactTarget || 0) || 0),
            directedFallbackTarget: (Number(planBase.summary.directedFallbackTarget || 0) || 0) + (Number(planBoost.summary.directedFallbackTarget || 0) || 0),
            universalTarget: (Number(planBase.summary.universalTarget || 0) || 0) + (Number(planBoost.summary.universalTarget || 0) || 0)
          }
        : summary;
      return {
        ...r,
        motoristas,
        reforcoSlots: Lboost,
        pmg: {
          p: Math.max(0, Number(pmg.p || 0) || 0),
          m: Math.max(0, Number(pmg.m || 0) || 0),
          g: Math.max(0, Number(pmg.g || 0) || 0),
          fixo: Math.max(0, Number(pmg.fixo || 0) || 0)
        },
        v4: merged || {
          mode: 'city_fallback',
          reason: 'plan_unavailable',
          target: L,
          directedPercent: v4NeighborhoodDirectedPercent,
          exactPercent: v4ExactNeighborhoodPercent,
          neighborhoodsCount: 0,
          coveredNeighborhoodsCount: 0,
          coveredExactNeighborhoodsCount: 0,
          coveredFallbackNeighborhoodsCount: 0,
          mappedNeighborhoodsCount: 0,
          emptyNeighborhoodsCount: 0,
          directedTarget: 0,
          directedExactTarget: 0,
          directedFallbackTarget: 0,
          universalTarget: 0,
          remainingCityLocationsCount: 0,
          universalLocationsCount: 0,
          neighborhoods: []
        }
      };
    });
    queue = buildRobeV4ShuffledQueue(slotBuckets, { antiStreakPenalty: tuning.antiStreakPenalty });
  } else {
    const baseCounts = {};
    const boostCounts = {};
    let anyBoost = false;
    for (const city of cities) {
      const effN = Math.max(0, Number(calc.countsByCity && calc.countsByCity[city] || 0) || 0);
      const delta = boostDeltaForCity(city);
      if (delta > 0) anyBoost = true;
      boostCounts[city] = delta;
      baseCounts[city] = Math.max(0, effN - delta);
    }
    rowsOut = rowsOut.map((r) => {
      const city = String(r.city || '').trim();
      return {
        ...r,
        motoristas: realMotoristasFor(city, r.motoristas),
        reforcoSlots: city ? (boostCounts[city] || 0) : 0
      };
    });
    queue = anyBoost
      ? buildRobeV2ShuffledQueueWithBoost(baseCounts, boostCounts, { antiStreakPenalty: tuning.antiStreakPenalty })
      : buildRobeV2ShuffledQueue(calc.countsByCity, { antiStreakPenalty: tuning.antiStreakPenalty });
  }
  if (!queue.length) return { ok: false, error: 'empty_queue_generated' };
  const now = Date.now();
  const pr = Number(tuning.prefetchRatio);
  const prefetchRatio = Number.isFinite(pr) ? Math.max(0.01, Math.min(0.8, pr)) : 0.10;
  const prefetchMin = Math.max(1, Math.min(200, Math.floor(Number(tuning.prefetchMin || 5) || 5)));
  const prefetchMax = Math.max(prefetchMin, Math.min(500, Math.floor(Number(tuning.prefetchMax || 20) || 20)));
  return {
    ok: true,
    queue,
    prefetchThreshold: Math.max(prefetchMin, Math.min(prefetchMax, Math.floor(Math.max(1, queue.length) * prefetchRatio) || prefetchMax)),
    meta: {
      reason,
      requestId: stats.requestId || null,
      generatedAt: now,
      country: countryId,
      statsCountry: stats.country || countryId,
      citiesCount: cities.length,
      queueMode: workMode === 'v5_accounts' ? 'v5_accounts' : (isV4 ? 'v4_bairros' : (isV3 ? 'v3_pmg' : 'v2_auto')),
      configSig: JSON.stringify({
        country: countryId,
        workMode: String(robeCfg.workMode || 'v1'),
        cooldownMinMinutes: Number(robeCfg.cooldownMinMinutes || 0) || 0,
        cooldownMaxMinutes: Number(robeCfg.cooldownMaxMinutes || 0) || 0,
        ...v4ConfigSigExtra,
        cities: cities.map((c) => cityNormKey(c)),
        v2Tuning: tuning || null
      }),
      totalProfiles: plan.totalProfiles,
      avgCooldownMin: Number(plan.avgCooldownMin.toFixed(3)),
      targetN: plan.targetN,
      missingCities: stats.missingCities || [],
      signalSummary: { keyed, signal, totalCities: cities.length },
      degraded: !!degradedReason,
      degradedReason,
      boostSig: stats.boostSig != null ? String(stats.boostSig) : '',
      params: {
        ...((calc.params && typeof calc.params === 'object') ? calc.params : {}),
        ...(isV4 ? { v4NeighborhoodDirectedPercent } : {})
      },
      rows: rowsOut
    },
    planGeneratedAt: now,
    planValidUntil: now + ROBE_V2_REGEN_COOLDOWN_MS,
    planTargetN: plan.targetN
  };
}

const ROBE_V2_REGEN_STALE_MS = 3 * 60 * 1000;

function robeV2RegenClaimIsStale(state, now = Date.now()) {
  if (!state || state.regenPending !== true) return false;
  const id = String(state.regenInFlightId || '');
  if (!id) return true;
  const started = Number(id.split(':')[1] || 0) || 0;
  if (!started) return true;
  return (now - started) > ROBE_V2_REGEN_STALE_MS;
}

async function scheduleRobeV2Regeneration({ reason = 'low_queue', wait = false } = {}) {
  if (!robeV2RegenPromise) {
    robeV2RegenPromise = (async () => {
      let generationId = null;
      try {
        await withRobeV2QueueLock((state) => {
          const now = Date.now();
          const backoffUntil = Number(state.failures && state.failures.backoffUntil || 0) || 0;
          if (backoffUntil > now) return state;
          if (robeV2RegenClaimIsStale(state, now)) {
            try {
              logger.warn('[ROBE][v2] regenPending stale; retomando geracao', {
                reason: String(reason || '').slice(0, 80),
                regenInFlightId: String(state.regenInFlightId || '').slice(0, 80),
                ageMs: now - (Number(String(state.regenInFlightId || '').split(':')[1] || 0) || now)
              });
            } catch {}
            state.regenPending = false;
            state.regenInFlightId = null;
          }
          if (state.regenPending === true) return state;
          generationId = `${process.pid}:${now}:${Math.random().toString(16).slice(2, 8)}`;
          state.regenPending = true;
          state.regenInFlightId = generationId;
          return state;
        });
        if (!generationId) return { ok: true, skipped: true, reason: 'regen_already_pending_or_backoff' };
        const block = await generateRobeV2QueueBlock({ reason });
        await withRobeV2QueueLock((state) => {
          const same = String(state.regenInFlightId || '') === String(generationId || '');
          state.regenPending = false;
          state.regenInFlightId = null;
          if (!same) return state;
          if (!block.ok) {
            const failCount = Math.max(1, Number(state.failures && state.failures.count || 0) + 1);
            const backoff = Math.min(30 * 60 * 1000, Math.max(30 * 1000, (2 ** Math.min(8, failCount)) * 1000));
            state.failures = { count: failCount, lastAt: Date.now(), backoffUntil: Date.now() + backoff };
            state.meta = {
              ...(state.meta && typeof state.meta === 'object' ? state.meta : {}),
              lastError: String(block.error || 'regen_failed'),
              lastErrorAt: Date.now()
            };
            return state;
          }
          const oldLen = Array.isArray(state.queue) ? state.queue.length : 0;
          const consumedTotal = Math.max(0, Number(state.consumedTotal || 0) || 0);
          if(block.meta.queueMode==='v5_accounts'){require('./robeV5').installBlock(state,block);state.queue=Object.values(state.v5.pools).flatMap(p=>p.pending);}else state.queue = (Array.isArray(state.queue) ? state.queue : []).concat(block.queue);
          state.prefetchThreshold = Number(block.prefetchThreshold || state.prefetchThreshold || 20) || 20;
          state.planGeneratedAt = Number(block.planGeneratedAt || Date.now()) || Date.now();
          state.planValidUntil = Number(block.planValidUntil || (Date.now() + ROBE_V2_REGEN_COOLDOWN_MS)) || (Date.now() + ROBE_V2_REGEN_COOLDOWN_MS);
          state.planTargetN = Number(block.planTargetN || 0) || 0;
          state.lastRegenAt = Date.now();
          state.failures = { count: 0, lastAt: 0, backoffUntil: 0 };
          state.meta = block.meta || null;

          // Observabilidade: "último bloco" (mesmo se foi prefetch com itens antigos ainda na frente).
          state.lastBlock = {
            generatedAt: Number(block.meta && block.meta.generatedAt || state.planGeneratedAt || Date.now()) || Date.now(),
            targetN: Number(block.meta && block.meta.targetN || state.planTargetN || 0) || 0,
            citiesCount: Number(block.meta && block.meta.citiesCount || 0) || null,
            reason: String(block.meta && block.meta.reason || reason || '').slice(0, 120) || null,
            requestId: (block.meta && block.meta.requestId) ? String(block.meta.requestId) : null,
            queueMode: (block.meta && block.meta.queueMode) ? String(block.meta.queueMode) : null,
            params: (block.meta && block.meta.params) ? block.meta.params : null,
            rows: Array.isArray(block.meta && block.meta.rows) ? block.meta.rows : null
          };
          state.lastBlockQueueLen = Array.isArray(block.queue) ? block.queue.length : 0;
          state.lastBlockStartAtConsumedTotal = block.meta.queueMode==='v5_accounts' ? consumedTotal : consumedTotal + oldLen;
          return state;
        });
        return { ok: true };
      } catch (e) {
        try {
          await withRobeV2QueueLock((state) => {
            state.regenPending = false;
            state.regenInFlightId = null;
            const failCount = Math.max(1, Number(state.failures && state.failures.count || 0) + 1);
            const backoff = Math.min(30 * 60 * 1000, Math.max(30 * 1000, (2 ** Math.min(8, failCount)) * 1000));
            state.failures = { count: failCount, lastAt: Date.now(), backoffUntil: Date.now() + backoff };
            state.meta = {
              ...(state.meta && typeof state.meta === 'object' ? state.meta : {}),
              lastError: String((e && e.message) || e || 'regen_exception'),
              lastErrorAt: Date.now()
            };
            return state;
          });
        } catch {}
        return { ok: false, error: (e && e.message) || String(e) };
      } finally {
        robeV2RegenPromise = null;
      }
    })();
  }
  if (wait) return robeV2RegenPromise;
  robeV2RegenPromise.catch(() => {});
  return { ok: true, queued: true };
}

async function pickPostingSlotForRunV2(nome, { batch = null } = {}) {
  const cfg = serverConfig.readServerConfigEffective();
  const robeCfg = (cfg && cfg.robe) ? cfg.robe : {};
  const countryId = getRobeQueueCountryId(cfg);
  const workMode = String(robeCfg.workMode || 'v1').trim().toLowerCase();
  const cfgCities = normalizeCityList(robeCfg.cidadesExtrasGlobais);
  const v4NeighborhoodDirectedPercent = Math.max(
    0,
    Math.min(100, Math.floor(Number(robeCfg.v4NeighborhoodDirectedPercent != null ? robeCfg.v4NeighborhoodDirectedPercent : 90) || 90))
  );
  const v4ExactNeighborhoodPercent = Math.max(
    0,
    Math.min(100, Math.floor(Number(robeCfg.v4ExactNeighborhoodPercent != null ? robeCfg.v4ExactNeighborhoodPercent : 90) || 90))
  );
  const v4ConfigSigExtra = (workMode === 'v4_bairros' || workMode === 'v5_accounts')
    ? { v4NeighborhoodDirectedPercent, v4ExactNeighborhoodPercent }
    : {};
  const expectedSig = JSON.stringify({
    country: countryId,
    workMode: String(robeCfg.workMode || 'v1'),
    cooldownMinMinutes: Number(robeCfg.cooldownMinMinutes || 0) || 0,
    cooldownMaxMinutes: Number(robeCfg.cooldownMaxMinutes || 0) || 0,
    ...v4ConfigSigExtra,
    cities: cfgCities.map((c) => cityNormKey(c)),
    // IMPORTANTÍSSIMO: precisa espelhar exatamente o que foi salvo em meta.configSig,
    // senão cada consumo detecta "configMismatch", zera a fila e força regeneração.
    v2Tuning: (robeCfg && robeCfg.v2Tuning && typeof robeCfg.v2Tuning === 'object') ? robeCfg.v2Tuning : {}
  });
  if(workMode==='v5_accounts'){
    const v5=require('./robeV5');let accounts=await v5.roster({fresh:true}),recoveryCity=accounts.includes(nome)?null:await v5.recoveryCity(nome,cfg),selected=null,expired=false;
    const take=state=>{if(state.meta?.configSig!==expectedSig)return state;selected=v5.take(state,cfg,accounts,nome,{recoveryCity,batch});expired=Number(state.planValidUntil||0)<=Date.now();state.queue=Object.values(state.v5.pools||{}).flatMap(p=>p.pending);return state;};
    await withRobeV2QueueLock(take);
    if(!selected){await scheduleRobeV2Regeneration({reason:'v5_plan_required',wait:true});accounts=await v5.roster({fresh:true});recoveryCity=accounts.includes(nome)?null:await v5.recoveryCity(nome,cfg);await withRobeV2QueueLock(take);}
    if(!selected)throw Error('robe_v5_plan_unavailable');
    try{provisionAudit.append({ts:Date.now(),event:'robe_v5_slot_selected',nome,city:selected.city,size:selected.size,scope:selected.scope,assignmentRevision:selected.v5AssignmentRevision,identityRecovery:selected.v5IdentityRecovery});}catch{}
    if(expired||selected.v5CityCycleExhausted)scheduleRobeV2Regeneration({reason:selected.v5CityCycleExhausted?'v5_city_cycle_exhausted':'v5_plan_expired',wait:false}).catch(()=>{});
    return selected;
  }
  let chosen = { city: '', size: null, scope: null, neighborhoodId: null, neighborhoodName: null, locationPool: null };
  let queueAfter = 0;
  let threshold = 20;
  let expiredPlan = false;
  const takeOne = (state) => {
    const q = Array.isArray(state.queue) ? state.queue : [];
    if (q.length > 0) {
      const raw = q.shift();
      const slot = robeQueueItemToSlot(raw);
      if (slot.city) {
        chosen = slot;
        state.consumedTotal = Math.max(0, Number(state.consumedTotal || 0) || 0) + 1;
      }
    }
    state.queue = q;
    queueAfter = q.length;
    threshold = Math.max(1, Number(state.prefetchThreshold || 20) || 20);
    expiredPlan = Number(state.planValidUntil || 0) > 0 && Number(state.planValidUntil || 0) <= Date.now();
    return state;
  };
  await withRobeV2QueueLock((state) => {
    const stateSig = String(state && state.meta && state.meta.configSig || '');
    if (stateSig && stateSig !== expectedSig) {
      state.queue = [];
      state.planValidUntil = 0;
      state.planGeneratedAt = 0;
      clearRobeV2LastBlockState(state, 'config_mismatch');
      state.meta = {
        ...(state.meta && typeof state.meta === 'object' ? state.meta : {}),
        configMismatchDetectedAt: Date.now(),
        configMismatch: true
      };
    }
    return takeOne(state);
  });
  if (!chosen.city) {
    await scheduleRobeV2Regeneration({ reason: 'empty_queue_blocking', wait: true });
    await withRobeV2QueueLock((state) => takeOne(state));
  }
  if (!chosen.city) {
    const st = readRobeV2QueueState();
    const failCount = Math.max(0, Number(st && st.failures && st.failures.count || 0) || 0);
    const backoffUntil = Math.max(0, Number(st && st.failures && st.failures.backoffUntil || 0) || 0);
    const lastError = (st && st.meta && st.meta.lastError) ? String(st.meta.lastError) : 'none';
    throw new Error(`robe_v2_queue_empty:lastError=${lastError}:failures=${failCount}:backoffUntil=${backoffUntil}`);
  }
  if (queueAfter <= threshold || expiredPlan) {
    scheduleRobeV2Regeneration({ reason: queueAfter <= threshold ? 'prefetch_low_queue' : 'plan_expired', wait: false }).catch(() => {});
  }
  return chosen;
}

async function pickPostingCityForRunV2(nome) {
  const slot = await pickPostingSlotForRunV2(nome);
  const city = slot && slot.city ? String(slot.city).trim() : '';
  if (!city) return '';
  try {
    if (require('./countryGeo.js').isKnownCity(city) !== true) return '';
  } catch {
    return '';
  }
  return city;
}

async function robeV2WarmupNow({ reason = 'manual', force = false } = {}) {
  try {
    // V3/V4: garante pastas Desktop/fotos/{p,m,g} antes de gerar a fila.
    try {
      const cfg = serverConfig.readServerConfigEffective();
      const wm = String(cfg && cfg.robe && cfg.robe.workMode || '').trim().toLowerCase();
      if ((wm === 'v3_pmg' || wm === 'v4_bairros' || wm === 'v5_accounts') && fotos && typeof fotos.ensurePmgDirs === 'function') {
        const ensured = fotos.ensurePmgDirs();
        try {
          logger.info('[ROBE][v3-v4] ensurePmgDirs no warmup', {
            reason: String(reason || '').slice(0, 80),
            created: (ensured && ensured.created) || [],
            ok: !!(ensured && ensured.ok)
          });
        } catch {}
      }
    } catch {}
    if (force) {
      await withRobeV2QueueLock((state) => {
        state.queue = [];
        state.planValidUntil = 0;
        state.planGeneratedAt = 0;
        state.regenPending = false;
        state.regenInFlightId = null;
        state.failures = { count: 0, lastAt: 0, backoffUntil: 0 };
        clearRobeV2LastBlockState(state, 'forced_reset');
        state.meta = {
          ...(state.meta && typeof state.meta === 'object' ? state.meta : {}),
          forcedResetAt: Date.now(),
          forcedResetReason: String(reason || 'manual').slice(0, 120)
        };
        return state;
      });
    }
    const r = await scheduleRobeV2Regeneration({ reason: String(reason || 'manual'), wait: true });
    const st = readRobeV2QueueState();
    return {
      ok: true,
      regenResult: r || null,
      state: {
        queueTotal: Array.isArray(st.queue) ? st.queue.length : 0,
        consumedTotal: Math.max(0, Number(st.consumedTotal || 0) || 0),
        regenPending: !!st.regenPending,
        lastRegenAt: Number(st.lastRegenAt || 0) || 0,
        failures: st.failures || null,
        lastBlock: st.lastBlock || null
      }
    };
  } catch (e) {
    return { ok: false, error: (e && e.message) || String(e) };
  }
}

// Busca robusta por input com rótulo visível
async function findInputByLabel(page, labelText, timeout = 8000) {
  const xpaths = [
    `//label[.//span[normalize-space()="${labelText}"]]//input`,
    `//span[normalize-space()="${labelText}"]/ancestor::*[self::label or self::div][1]//input`,
    `//label[.="${labelText}"]//input`,
    `//input[@aria-label="${labelText}"]`,
    `//input[@placeholder="${labelText}"]`
  ];
  const started = Date.now();
  while (Date.now() - started < timeout) {
    for (const xp of xpaths) {
      const handles = await page.$x(xp);
      if (handles && handles[0]) return handles[0];
    }
    await sleep(180);
  }
  return null;
}

// Helper: localizar textarea por label (ex.: "Descrição")
async function findTextareaByLabel(page, labelText, timeout = 8000) {
  if (labelText === 'Descrição') {
    return require('./robeFormDetails').findField(page, labelText, { timeoutMs: timeout });
  }
  const started = Date.now();
  const xpaths = [
    `//div[.//span[normalize-space()="${labelText}"]]//textarea`,
    `//label[.//span[normalize-space()="${labelText}"]]//textarea`,
    `//span[normalize-space()="${labelText}"]/ancestor::*[self::div or self::label][1]//textarea`,
    `//textarea[@aria-label="${labelText}"]`,
    `//textarea[contains(@aria-label,"${labelText}")]`
  ];
  while (Date.now() - started < timeout) {
    for (const xp of xpaths) {
      try {
        const els = await page.$x(xp);
        if (els && els[0]) return els[0];
      } catch {}
    }
    await sleep(180);
  }
  return null;
}

// Clicar em um item por texto (fallback)
async function clickItemByText(page, text, timeout = 5000) {
  const xp = `//*[normalize-space()="${text}"]`;
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const els = await page.$x(xp);
    if (els && els[0]) {
      await els[0].click();
      return true;
    }
    await sleep(120);
  }
  0
  return false;
}

// Função robusta para detectar overlay "Limite atingido" e o novo bloqueio "você não pode criar classificados no momento" (multilíngue, headline/corpo autonome)
async function detectLimitOverlay(page, { timeoutMs = 15000, intervalMs = 350, debug = (process.env.LIMIT_DEBUG==='1') } = {}) {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const start = Date.now();
  let rounds = 0;

  async function checkOnce() {
    try {
      const v = await page.evaluate(() => {
        const norm = s => (s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
        const nodes = Array.from(document.querySelectorAll('h1,h2,span,div,p,section')).slice(0, 3000);
        const texts = nodes.map(el => norm(el.innerText || el.textContent || '')).filter(Boolean);
        const joined = texts.join(' ');

        // Headline/H2 novo: "você não pode criar ... no momento/agora"
        const h2Exact = texts.some(t =>
          /voce\s+nao\s+pode\s+criar\s+(classificados|anuncios|listagens?|itens?)\s+(no\s+momento|agora)/.test(t)
        );

        // Corpo PT: limites temporários para venda/classificados
        const ptTempLimit = (
          /ha\s+um\s+limite\s+temporar/.test(joined) &&
          (/itens?\s+voce\s+pode\s+vender/.test(joined) || /no\s+marketplace/.test(joined))
        );
        // Corpo EN: temporarily limit how many items you can post/sell
        const enTempLimit = (
          /(there('|’)?s|there\s+is)\s+a\s+temporar(?:y)?\s+limit/.test(joined) &&
          /(how\s+many\s+items\s+you\s+(can|may)\s+(list|sell)|marketplace)/.test(joined)
        );
        // Corpo ES: hay un limite temporal ...
        const esTempLimit = (
          /(hay|existe)\s+un\s+limite\s+tempor/.test(joined) &&
          /(cuantos\s+articulos\s+puedes\s+(publicar|vender)|marketplace)/.test(joined)
        );

        // Corpo PT: "você não pode criar ..."
        const ptCantCreate = /voce\s+nao\s+pode\s+criar\s+(classificados|anuncios|listagens?|itens?)\s+(no\s+momento|agora)/.test(joined);

        const strong = h2Exact || ptCantCreate || ptTempLimit || enTempLimit || esTempLimit;

        return { strong, h2Exact, ptCantCreate, ptTempLimit, enTempLimit, esTempLimit };
      });
      return v || { strong:false };
    } catch {
      return { strong:false };
    }
  }
  while ((Date.now() - start) < timeoutMs) {
    rounds++;
    const res = await checkOnce();
    if (debug) {
      try { require('./issues.js').append && require('./issues.js').append('system', 'mil_action', `limit_poll round=${rounds} res=${JSON.stringify(res)}`); } catch {}
    }
    if (res.strong) return true;
    await sleep(intervalMs);
  }
  return false;
}

// Detectar “Limite atingido” ao criar/publicar
async function detectLimitReached(page) {
  try {
    const v = await page.evaluate(() => {
      const norm = s => (s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
      const arr = Array.from(document.querySelectorAll('h1,h2,span,div')).slice(0,2000)
        .map(el => norm(el.innerText||el.textContent||''));
      const h2Limit = arr.some(t => /limite atingido/.test(t));
      const msg = arr.some(t => t.includes('voce nao pode mais criar novos classificados') && t.includes('limite') && t.includes('frequencia'));
      return h2Limit && msg;
    });
    return !!v;
  } catch { return false; }
}

// Botão habilitado por texto
function robeButtonCanon(raw) {
  const n = String(raw || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
  if (n === 'publicar' || n === 'publish' || n === 'post' || n === 'postar') return 'publicar';
  if (n === 'avancar' || n === 'next' || n === 'continuar' || n === 'continue' || n === 'proximo') return 'avancar';
  return '';
}

async function findFooterAction(page, timeout = 700) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const handle = await page.evaluateHandle(() => {
      const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
      const canonOf = (raw) => {
        const n = norm(raw);
        if (n === 'publicar' || n === 'publish' || n === 'post' || n === 'postar') return 'publicar';
        if (n === 'avancar' || n === 'next' || n === 'continuar' || n === 'continue' || n === 'proximo') return 'avancar';
        return '';
      };
      const labelOf = (el) => {
        const aria = el.getAttribute('aria-label') || '';
        if (canonOf(aria)) return aria;
        const line = String(el.innerText || el.textContent || '').split('\n')[0];
        return line;
      };
      const hiddenByAncestor = (el) => {
        let node = el;
        while (node && node !== document.body) {
          if (node.getAttribute && (node.getAttribute('aria-hidden') === 'true' || node.hasAttribute('hidden') || node.hasAttribute('inert'))) return true;
          node = node.parentElement;
        }
        return false;
      };
      // During in-place navigation the seller page can remain mounted.
      // Never resolve the wizard footer against a button in that background.
      const dialogs = Array.from(document.querySelectorAll('[role="dialog"],[aria-modal="true"],dialog[open]')).filter(node => {
        const r = node.getBoundingClientRect(), s = getComputedStyle(node);
        return !hiddenByAncestor(node) && r.width > 2 && r.height > 2 && s.visibility !== 'hidden' && s.display !== 'none' && s.opacity !== '0';
      });
      const dialog = dialogs.at(-1);
      if (dialog) {
        const name = norm([dialog.getAttribute('aria-label'), ...Array.from(dialog.querySelectorAll('h1,h2,[role="heading"]'), el => el.innerText)].join(' '));
        const editor = dialog.querySelector('input[aria-label="Título"],input[aria-label="Title"],input[type="file"][accept*="image"]');
        if (!editor && !/classificado|item para venda|item for sale|create listing|post to more places|anunciar em mais locais|publicar em mais locais|anunciar em grupos|listing preview/.test(name)) return null;
      }
      const hits = [];
      const nodes = Array.from((dialog || document).querySelectorAll('button, [role="button"]'));
      for (const el of nodes) {
        if (!canonOf(labelOf(el))) continue;
        if (el.getAttribute('aria-disabled') === 'true' || el.disabled === true) continue;
        if (hiddenByAncestor(el)) continue;
        const st = window.getComputedStyle(el);
        if (!st || st.display === 'none' || st.visibility === 'hidden' || st.pointerEvents === 'none') continue;
        const r = el.getBoundingClientRect();
        if (!r || r.width < 8 || r.height < 8) continue;
        const onScreen = r.bottom > 0 && r.right > 0 && r.top < window.innerHeight && r.left < window.innerWidth;
        hits.push({ el, top: r.top, onScreen });
      }
      if (!hits.length) return null;
      const visible = hits.filter(hit => hit.onScreen).sort((a, b) => b.top - a.top);
      if (visible.length) return visible[0].el;
      // A single eligible footer can be below the viewport after filling the
      // location. clickOnce scrolls it into view and waits for a stable hit.
      return hits.length === 1 ? hits[0].el : null;
    }).catch(() => null);
    const el = handle && typeof handle.asElement === 'function' ? handle.asElement() : null;
    if (el) {
      const names = await page.evaluate((node) => {
        const aria = node.getAttribute('aria-label') || '';
        const text = String(node.innerText || node.textContent || '').split('\n')[0];
        return {aria,text};
      }, el).catch(() => null);
      const kind = robeButtonCanon(names?.aria) || robeButtonCanon(names?.text);
      if (kind) return { handle: el, kind };
    }
    try { if (handle && typeof handle.dispose === 'function') await handle.dispose(); } catch {}
    await sleep(120);
  }
  return null;
}

async function findEnabledButton(page, label, timeout = 700) {
  const want = robeButtonCanon(label);
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const found = await findFooterAction(page, 120);
    if (found && (!want || found.kind === want)) return found.handle;
    try { if (found && found.handle && found.handle.dispose) await found.handle.dispose(); } catch {}
    if (Date.now() - start >= timeout) break;
    await sleep(80);
  }
  return null;
}

async function dismissOpenListbox(page) {
  for (let i = 0; i < 2; i++) {
    const open = await page.evaluate(() => !!document.querySelector('[role="listbox"]')).catch(() => false);
    if (!open) return;
    try {
      await page.evaluate(() => {
        const active = document.activeElement;
        if (active && typeof active.blur === 'function') active.blur();
      });
    } catch {}
    await sleep(120);
    const still = await page.evaluate(() => !!document.querySelector('[role="listbox"]')).catch(() => false);
    if (!still) return;
    try { await page.keyboard.press('Escape'); } catch {}
    await sleep(180);
  }
}

async function dismissListingError(page) {
  const closed = await page.evaluate(() => {
    const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
    // An old seller-card error behind the editor is not a current modal error.
    const dialogs = [...document.querySelectorAll('[role="dialog"],[aria-modal="true"],dialog[open]')].filter(el => {
      const rect = el.getBoundingClientRect(), style = getComputedStyle(el);
      return !el.closest('[hidden],[aria-hidden="true"],[inert]') && rect.width > 2 && rect.height > 2 && style.display !== 'none' && style.visibility !== 'hidden';
    });
    const dialog = dialogs.at(-1);
    if (!dialog || !norm(dialog.innerText).includes('ocorreu um erro') ||
        dialog.querySelector('input[aria-label="Título"],input[aria-label="Title"],input[type="file"]')) return false;
    const buttons = Array.from(dialog.querySelectorAll('button, [role="button"]'));
    const btn = buttons.find((el) => norm(el.getAttribute('aria-label') || el.innerText || '') === 'fechar' &&
      !el.disabled && el.getAttribute('aria-disabled') !== 'true');
    if (!btn) return false;
    btn.click();
    return true;
  }).catch(() => false);
  if (closed) await sleep(500);
  return !!closed;
}

async function forensicScreenshot(page, nome, label) {
  try {
    const dir = require('path').join(__dirname, '..', 'dados', 'perfis', String(nome||'system'));
    require('fs').mkdirSync(dir, { recursive: true });
    const file = require('path').join(dir, `${label}_${Date.now()}.png`);
    await page.screenshot({ path: file, fullPage: false }).catch(()=>{});
    return file;
  } catch { return null; }
}

// Helpers de clique exato e fluxo de botão (Avançar/Publicar)
async function clickExactCenter(page, handle) {
  await require('./uiCadence').pause(page, 250, 700);
  try { await handle.focus?.(); } catch {}
  const box = await handle.boundingBox().catch(()=>null);
  if (box && box.width > 0 && box.height > 0) {
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await sleep(20);
    await page.mouse.up();
  } else {
    await handle.click({ delay: jitter(ROBE_CLICK_DELAY_MIN_MS, ROBE_CLICK_DELAY_MAX_MS) }).catch(()=>{});
  }
}

async function clickOnce(page, handle, expectedKind = null, paced = false) {
  const ready = await require('./interactionReadiness').waitElement(page,handle,{timeoutMs:60000});
  if (!ready.ok) throw Error('compose_control_not_ready:'+ready.reason);
  if (!paced) await require('./uiCadence').pause(page, 250, 700);
  require('./interactionLease').assert(page);
  return page.evaluate((el, expected) => {
    const canon = raw => {
      const name = String(raw || '').normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/\s+/g,' ').trim().toLowerCase();
      if (['publicar','publish','post','postar'].includes(name)) return 'publicar';
      if (['avancar','next','continuar','continue','proximo'].includes(name)) return 'avancar';
      return '';
    };
    const actualKind = canon(el.getAttribute('aria-label')) || canon(String(el.innerText || el.textContent || '').split('\n')[0]);
    // React reuses the footer node across wizard stages. Recheck in the same
    // browser task as the click; a stale Next must never submit an unarmed ad.
    if (!el.isConnected || el.disabled || el.getAttribute('aria-disabled') === 'true' || expected && actualKind !== expected)
      return {clicked:false, actualKind};
    el.click();
    return {clicked:true, actualKind};
  }, handle, expectedKind);
}

async function openAccountWorkPage(browser, nome) {
  if(browser.__ctUnifiedDirect){const main=await browser.__ctUnifiedDirect.primaryPage();return {main,work:main};}
  const listed = await browser.pages().catch(() => []);
  const live = (listed || []).filter((p) => {
    try { return !(p && typeof p.isClosed === 'function' && p.isClosed()); } catch { return false; }
  });
  const isMessages = (p) => {
    try { return /facebook\.com\/messages/i.test(String(p.url() || '')); } catch { return false; }
  };
  const main = live.find(isMessages) || live[0] || null;
  let work = live.find((p) => p && p !== main) || null;
  if (!work) {
    work = await newPageDaConta(browser, nome, { source: 'robe_selling_wifi' });
  }
  try { work.__ctRobeWorkTab = true; } catch {}
  return { main, work };
}

async function closeAccountWorkPage(browser, work) {
  if (isPrimaryWorkPage(work)) return;
  const listed = browser ? await browser.pages().catch(() => []) : [];
  const doomed = [];
  const push = (p) => { if (p && !doomed.includes(p)) doomed.push(p); };
  push(work);
  for (const p of listed || []) {
    try {
      if (!p || (typeof p.isClosed === 'function' && p.isClosed())) continue;
      if (p.__ctRobeWorkTab === true) { push(p); continue; }
      const url = String(p.url() || '');
      if (/facebook\.com\/messages/i.test(url)) continue;
      if (/marketplace\/you\/(selling|dashboard)/i.test(url)) push(p);
    } catch {}
  }
  for (const p of doomed) {
    try { await p.close({ runBeforeUnload: false }); } catch {}
  }
}

async function waitPublishLeftProxy(rail, base) {
  if (!Number.isFinite(base)) return { ok: false, bytes: 0, reason: 'missing_publish_baseline' };
  const started = Date.now();
  let last = base;
  let quietSince = 0;
  while (Date.now() - started < 8000) {
    const now = typeof rail.bytesToProxy === 'function' ? rail.bytesToProxy() : base;
    const sent = now - base;
    if (sent >= 2048) {
      if (now === last) {
        if (!quietSince) quietSince = Date.now();
        if (Date.now() - quietSince >= 500) return { ok: true, bytes: sent };
      } else {
        quietSince = 0;
        last = now;
      }
    }
    await sleep(100);
  }
  const end = typeof rail.bytesToProxy === 'function' ? rail.bytesToProxy() : base;
  return { ok: false, bytes: end - base };
}

async function clickFlowExactRetry(page, nome, { maxSteps = 24, publishMaxRetries = 3, waitAfterAdvanceMs = 400, onBeforePublish = null, onPublishClick = null } = {}) {
  const sequence = [];
  let publishClicked = false;
  let publishTries = 0;
  const maxPublishTries = Math.max(1, Math.floor(Number(publishMaxRetries) || 1));
  for (let step = 1; step <= maxSteps; step++) {
    try { if (await dismissListingError(page)) stepLog.appendJSONL(nome, 'robe', {step:'composer_error_modal_dismissed'}); } catch {}
    try { await dismissOpenListbox(page); } catch {}
    // O botão de baixo da tela é o da etapa atual.
    // Publicar só ganha quando ele mesmo está na tela. Avançar ganha quando é ele.
    const action = await findFooterAction(page, step === 1 ? 2500 : 1200);
    if (action) {
      const rail = page.browser && page.browser().__ctRobeRail;
      stepLog.appendJSONL(nome, 'robe', {step:'composer_stage_ready', action:action.kind, sequence:sequence.slice(), traffic:rail?.trafficSnapshot?.() || null});
    }
    if (action && action.kind === 'publicar') {
      if (publishTries >= maxPublishTries) break;
      if (typeof onBeforePublish === 'function') {
        const prior = await onBeforePublish();
        if (publishClicked && prior?.confirmed) break;
        if (publishClicked && prior?.pending) { await sleep(500); continue; }
      }
      await sleep(600);
      // Pace before arming the side-effect journal, never while marked sent.
      await require('./uiCadence').pause(page, 250, 700);
      if (typeof onPublishClick === 'function') {
        const latest = await onPublishClick();
        if (publishClicked && latest?.confirmed) break;
        if (publishClicked && latest?.pending) { await sleep(500); continue; }
      }
      const beforeUrl = page.url();
      const clicked = await clickOnce(page, action.handle, 'publicar', true);
      if (clicked?.clicked === false) {
        stepLog.appendJSONL(nome, 'robe', {step:'composer_action_changed', expected:'publicar', actual:clicked.actualKind});
        try { await action.handle.dispose(); } catch {}
        continue;
      }
      publishTries++;
      sequence.push('publicar');
      publishClicked = true;
      let advanced = false;
      try {
        const changed = await page.waitForFunction((button, before) => {
          if (location.href !== before || !button.isConnected) return true;
          const r = button.getBoundingClientRect(), style = getComputedStyle(button);
          return button.disabled === true || button.getAttribute('aria-disabled') === 'true' || button.getAttribute('aria-busy') === 'true' ||
            style.display === 'none' || style.visibility === 'hidden' || r.width < 2 || r.height < 2 ||
            !!button.querySelector('[role="progressbar"],[aria-busy="true"],svg[aria-label*="carregando"]');
        }, { timeout: 20000 }, action.handle, beforeUrl);
        advanced = !!changed;
        await changed.dispose?.();
      } catch (error) {
        if (!/timeout/i.test(String(error.name || '') + ' ' + String(error.message || ''))) {
          if (page.url() !== beforeUrl || page.isClosed?.()) advanced = true;
          else throw error;
        }
      } finally { try { await action.handle.dispose(); } catch {} }
      stepLog.appendJSONL(nome, 'robe', { step: 'publish_click_attempt', publishTries, maxPublishTries, advanced });
      if (advanced || publishTries >= maxPublishTries) break;
      continue;
    }
    if (publishClicked) break;
    if (action && action.kind === 'avancar') {
      const clicked = await clickOnce(page, action.handle, 'avancar');
      try { await action.handle.dispose(); } catch {}
      if (clicked?.clicked === false) {
        stepLog.appendJSONL(nome, 'robe', {step:'composer_action_changed', expected:'avancar', actual:clicked.actualKind});
        continue;
      }
      sequence.push('avancar');
      await require('./uiCadence').pause(page, Math.max(1500, Number(waitAfterAdvanceMs) || 0));
      continue;
    }
    await sleep(200);
  }
  if (!publishClicked) {
    try {
      const evidence = await require('./robeFailureEvidence').read(page);
      stepLog.appendJSONL(nome, 'robe', { step: 'composer_unsubmitted_evidence', sequence, evidence });
    } catch (error) {
      stepLog.appendJSONL(nome, 'robe', { step: 'composer_unsubmitted_capture_unavailable', error: String(error.message || error).slice(0, 180) });
    }
  }
  return { sequence, publishClicked };
}

// --- O PATCH PRINCIPAL: clique só uma vez, espera o botão PUBLICAR ficar cinza/desabilitado/spinner ---
async function clickPublishAndWaitState(page, nome, {
  maxTries = 3,
  publishLabel = 'Publicar',
  waitSpinnerTimeoutMs = 12000
} = {}) {
  const norm = s => String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim();
  let tries = 0, clicked = false;
  for (; ++tries <= maxTries;) {
    // 1. Localiza o botão habilitado, azul, texto exato!
    const btn = await robustFindEnabledButton(page, [publishLabel], 2000);
    if (!btn) {
      await forensicScreenshot(page, nome, `no_publish_btn_${tries}`);
      return { clicked: false, confirmed: false, reason: 'no_btn' };
    }
    // Estado _antes_
    const btnTxt = (await page.evaluate(el => el.innerText || el.textContent || '', btn)).trim();
    const disabled = await page.evaluate(el => el.disabled || el.getAttribute('aria-disabled') === 'true' || el.getAttribute('tabindex') === '-1', btn);

    if (norm(btnTxt) !== norm(publishLabel) || disabled) {
      await forensicScreenshot(page, nome, `publish_btn_not_ready_${tries}`);
      return { clicked: false, confirmed: false, reason: 'not_ready' };
    }
    await forensicScreenshot(page, nome, `before_click_publish_${tries}`);

    // 2. Clique!
    let clickOk = false;
    try { await btn.focus(); await btn.click({ delay: jitter(ROBE_CLICK_DELAY_MIN_MS, ROBE_CLICK_DELAY_MAX_MS) }); clickOk = true; } catch {}
    clicked = true;
    await forensicScreenshot(page, nome, `after_click_publish_${tries}`);

    // 3. Espera: botão PUBLICAR muda para cinza/desabilitado/spinner?
    try {
      const stateChange = await page.waitForFunction((_label) => {
        const norm = s => String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim();
        const btns = Array.from(document.querySelectorAll('button,div[role="button"],a[role="button"]'));
        for (const el of btns) {
          const t = (el.innerText || el.textContent || '').trim();
          if (norm(t) === norm(_label)) {
            const disabled = el.getAttribute('aria-disabled')==='true' || el.disabled || el.getAttribute('tabindex')==='-1';
            // botão virou cinza/desabilitado: AGUARDE, NÃO RECLIQUE
            if (disabled) return true;
            // spinner? (verifica o loading… icone/svg dentro do botão)
            const hasSpinner = !!el.querySelector('svg[aria-label*="carregando"], svg, div[aria-label*="carregando"]');
            if (hasSpinner) return true;
          }
        }
        // botão sumiu? página mudou
        const hasBtn = btns.some(el => norm(el.innerText || el.textContent || '') === norm(_label));
        if (!hasBtn) return true;
        // Página já foi para painel seller?
        if (/marketplace\/(you\/selling|profile|you\/dashboard)/.test(location.pathname)) return true;
        // Rota changed (step audience?) ok também
        if (/[?&]step=/.test(location.search)) return true;
        return false;
      }, {timeout: waitSpinnerTimeoutMs}, publishLabel);
      if (stateChange) return { clicked: true, confirmed: true };
    } catch {}
    // Se não virou cinza, tenta de novo até maxTries
  }
  return { clicked, confirmed: false, reason: 'never_disabled' };
}
// ===================== FIM PATCH MILITAR ======================

// NOVOS HELPERS (PATCH DINÂMICO AVANÇAR/PUBLICAR)
function normLabel(s) {
  try { return String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim().toLowerCase(); }
  catch { return String(s||'').trim().toLowerCase(); }
}
function canonicalLabel(tNorm) {
  if (tNorm === 'avançar' || tNorm === 'avancar') return 'avancar';
  if (tNorm === 'publicar') return 'publicar';
  return tNorm;
}

// NOVOS HELPERS ATUALIZADOS: meta e resolução robusta de botões
function __robeComputeButtonMeta(el, wantedCanon) {
  function N(s){ try { return String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim().toLowerCase(); } catch { return String(s||'').trim().toLowerCase(); } }
  function BTN_labelCanonFromText(txt) {
    const t = N(txt);
    if (!t) return null;
    // publicar em pt/en e variantes
    if (
      t === "publicar" ||
      t.startsWith("publicar") ||
      t.includes("postar") ||
      t === "post" ||
      t.startsWith("post ") ||
      t.includes("publish")
    ) return "publicar";
    // avancar, continuar, próximo em pt/en
    if (
      t === "avancar" ||
      t === "avançar" ||
      t.startsWith("avancar") ||
      t.startsWith("avançar") ||
      t.includes("próximo") ||
      t.includes("proximo") ||
      t.includes("continuar") ||
      t.includes("continue") ||
      t === "next"
    ) return "avancar";
    return null;
  }
  function BTN_isTargetLabel(txt, wantedCanon) {
    const canon = BTN_labelCanonFromText(txt);
    if (!wantedCanon) return canon === "publicar" || canon === "avancar";
    return canon === wantedCanon;
  }
  function findWizardRoot(){
    const mains = Array.from(document.querySelectorAll('[role="main"]'));
    const hasCreateSignals = (el) => {
      const txt = (el.innerText||'').toLowerCase();
      if (/(prévia|previa|detalhes|para vender|anunciar em mais locais|os itens do marketplace são públicos)/i.test(txt)) return true;
      if (el.querySelector('input[aria-label="Título"],input[aria-label="Localização"],label[role="combobox"] span')) return true;
      return false;
    };
    for (const m of mains) if (hasCreateSignals(m)) return m;
    const dlg = Array.from(document.querySelectorAll('[role="dialog"]'))
      .find(d => /marketplace|criar|anunciar/i.test((d.getAttribute('aria-label')||d.innerText||'').toLowerCase()));
    return dlg || document.body;
  }
  const root = findWizardRoot();
  const st = window.getComputedStyle(el);
  const r = el.getBoundingClientRect();
  const text = (el.getAttribute('aria-label') || el.innerText || el.textContent || '').trim();
  const t = N(text);
  const visible = !!(st && st.visibility!=='hidden' && st.display!=='none' && r && r.width>=20 && r.height>=16);
  const ariaDisabled = el.getAttribute('aria-disabled')==='true';
  const tabIndex = el.getAttribute('tabindex') || '';
  const disabledProp = el.disabled===true;
  const hasSpinner = !!el.querySelector('svg[role="progressbar"], div[role="progressbar"], [aria-busy="true"], svg[aria-label*="carregando"]');
  const inDialog = !!el.closest('[role="dialog"]');
  const inNav = !!el.closest('[role="navigation"],[role="banner"],header');
  const inRoot = !!(root && root.contains(el));
  const fixed = st.position==='fixed';
  const sticky = st.position==='sticky';
  const peNone = st.pointerEvents==='none';
  const inViewport = r && r.width>0 && r.height>0 && (r.bottom>0) && (r.right>0) && (r.top<window.innerHeight) && (r.left<window.innerWidth);
  let occluded = true;
  if (inViewport) {
    const cx = Math.min(window.innerWidth-1, Math.max(1, Math.floor(r.left + r.width/2)));
    const cy = Math.min(window.innerHeight-1, Math.max(1, Math.floor(r.top + r.height/2)));
    const top = document.elementFromPoint(cx, cy);
    occluded = !!(top && top!==el && !el.contains(top));
  }
  const rootIsDialog = !!(root && root.getAttribute && root.getAttribute('role') === 'dialog');
  const inWizardDialog = inDialog && rootIsDialog && root && root.contains(el);
  const allowedDialogGate = (!inDialog) || inWizardDialog;
  const allowedFixedGate = (st.position !== 'fixed') || inWizardDialog || inRoot;
  const enabled =
    BTN_isTargetLabel(text, wantedCanon) &&
    visible &&
    !ariaDisabled && !disabledProp && tabIndex !== '-1' &&
    !hasSpinner && !peNone &&
    allowedDialogGate &&
    !inNav &&
    inRoot &&
    allowedFixedGate &&
    inViewport &&
    !occluded;
  const z = parseInt(st.zIndex||'0',10)||0;
  return {
    t, labelCanon: BTN_labelCanonFromText(text),
    visible, ariaDisabled, tabIndex, disabledProp, hasSpinner,
    inDialog, inNav, inRoot, position: st.position, pointerEvents: st.pointerEvents,
    inViewport, occluded, z,
    rect: { x: r?.x||0, y: r?.y||0, w: r?.width||0, h: r?.height||0 },
    enabled,
    outerHTML: (el.outerHTML||'').slice(0,700)
  };
}

async function waitButtonEffect(page, clickedLabelCanon, { timeoutMs = 8000, hrefBefore = null } = {}) {
  const href0 = hrefBefore || await page.evaluate(() => location.href).catch(()=>null);
  try {
    const ok = await page.waitForFunction((lab, href0) => {
      function N(s){ try { return String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim().toLowerCase(); } catch { return String(s||'').trim().toLowerCase(); } }
      const matches = (txt) => {
        const t = (txt||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim();
        if (lab==='publicar') return t.includes('publicar')||t.includes('postar')||t.includes('publish');
        if (lab==='avancar') return t.includes('avancar')||t.includes('avançar')||t.includes('próximo')||t.includes('continuar')||t.includes('next')||t.includes('continue')||t.includes('proximo');
        return false;
      };
      const btns = Array.from(document.querySelectorAll('button,div[role="button"],a[role="button"]'));
      let exists = false, disabled=false, spinner=false;
      for (const el of btns) {
        const t = N(el.getAttribute('aria-label') || el.innerText || el.textContent || '');
        if (!matches(t)) continue;
        exists = true;
        const ariaDisabled = el.getAttribute('aria-disabled')==='true';
        const tabIndex = el.getAttribute('tabindex') || '';
        const disProp = el.disabled===true;
        const sp = !!el.querySelector('svg[role="progressbar"], [role="progressbar"], [aria-busy="true"], svg[aria-label*="carregando"]');
        if (ariaDisabled || disProp || tabIndex==='-1') disabled = true;
        if (sp) spinner = true;
      }
      const hrefChanged = (href0 && href0 !== location.href);
      const routeSelling = /marketplace\/(you\/selling|profile|you\/dashboard)/.test(location.pathname);
      return (!exists) || disabled || spinner || hrefChanged || routeSelling;
    }, { timeout: timeoutMs }, clickedLabelCanon, href0);
    return { ok: !!ok };
  } catch {
    return { ok:false, timeout:true };
  }
}

// Fonte de localizações (JSON do país atual). Sem fallback para Brasil.
function listLocalizacoesPorCidade(cidade) {
  try {
    return require('./countryGeo.js').listLocations(cidade);
  } catch {
    return [];
  }
}

function buildLocaisScopeOptions(locationScope) {
  const scope = locationScope && typeof locationScope === 'object' ? String(locationScope.scope || '').trim().toLowerCase() : '';
  if (scope === 'directed') {
    const neighborhoodId = String(locationScope && locationScope.neighborhoodId || '').trim();
    const locations = Array.isArray(locationScope && locationScope.locationPool)
      ? locationScope.locationPool.slice()
      : null;
    if (!neighborhoodId && !locations) return null;
    return {
      scopeId: neighborhoodId ? `bairro_${neighborhoodId}` : 'bairro_fallback',
      neighborhoodId,
      locations
    };
  }
  if (scope === 'universal' && Array.isArray(locationScope && locationScope.locationPool)) {
    const neighborhoodId = String(locationScope && locationScope.neighborhoodId || '').trim();
    return {
      scopeId: neighborhoodId ? `universal_${neighborhoodId}` : 'universal',
      neighborhoodId,
      locations: locationScope.locationPool
    };
  }
  return null;
}

async function confirmUsedByLocationScope(cidade, location, locationScope) {
  const scopeOptions = buildLocaisScopeOptions(locationScope);
  if (scopeOptions) return locais.confirmUsedForScope(cidade, location, scopeOptions);
  return locais.confirmUsed(cidade, location);
}

function pickLocalizacaoAleatoria(cidade) {
  const lista = listLocalizacoesPorCidade(cidade);
  if (!lista.length) return null;
  return lista[Math.floor(Math.random() * lista.length)];
}

function normalizeCityList(input) {
  const out = [];
  const seen = new Set();
  for (const raw of (Array.isArray(input) ? input : [])) {
    const v = String(raw || '').trim();
    if (!v) continue;
    const k = v.toLocaleLowerCase('pt-BR');
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(v);
  }
  return out;
}

function shuffleCityOrder(list) {
  const arr = Array.isArray(list) ? list.slice(0) : [];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

function buildPostingCityPool(manifest) {
  const principal = String(
    (manifest && (manifest.cidade || manifest.localizacao || manifest['localização'])) || ''
  ).trim();
  const extras = normalizeCityList(manifest && manifest.cidadesExtras);
  const globalExtras = (() => {
    try {
      const cfg = serverConfig.readServerConfigEffective();
      return normalizeCityList(cfg && cfg.robe && cfg.robe.cidadesExtrasGlobais);
    } catch {
      return [];
    }
  })();
  const pool = normalizeCityList([principal, ...extras.filter(c => c !== principal), ...globalExtras])
    .filter((c) => {
      try { return require('./countryGeo.js').isKnownCity(c) === true; } catch { return false; }
    });
  return pool;
}

function isCycleCompatible(cycle, pool) {
  if (!cycle || typeof cycle !== 'object') return false;
  const order = normalizeCityList(cycle.order);
  const want = normalizeCityList(pool);
  if (!order.length || order.length !== want.length) return false;
  const ordSet = new Set(order.map(v => v.toLocaleLowerCase('pt-BR')));
  const wantSet = new Set(want.map(v => v.toLocaleLowerCase('pt-BR')));
  if (ordSet.size !== wantSet.size) return false;
  for (const k of wantSet) if (!ordSet.has(k)) return false;
  const idx = Number(cycle.idx || 0);
  if (!Number.isFinite(idx) || idx < 0 || idx > order.length) return false;
  return true;
}

async function pickPostingCityForRun(nome) {
  let workMode = 'v1';
  try {
    const cfg = serverConfig.readServerConfigEffective();
    workMode = String(cfg && cfg.robe && cfg.robe.workMode || 'v1').trim().toLowerCase();
  } catch {}
  if (workMode === 'v2_auto' || workMode === 'v3_pmg' || (workMode === 'v4_bairros' || workMode === 'v5_accounts')) {
    const city = await pickPostingCityForRunV2(nome);
    if (!city) {
      throw new Error(
        workMode === 'v4_bairros'
          ? 'robe_v4_city_unavailable'
          : (workMode === 'v3_pmg' ? 'robe_v3_city_unavailable' : 'robe_v2_city_unavailable')
      );
    }
    return city;
  }
  let chosen = '';
  await manifestStore.update(nome, (m) => {
    m = m || {};
    const pool = buildPostingCityPool(m);
    if (!pool.length) {
      chosen = '';
      return m;
    }
    let cycle = isCycleCompatible(m.postCityCycle, pool)
      ? { ...m.postCityCycle, order: normalizeCityList(m.postCityCycle.order) }
      : { order: shuffleCityOrder(pool), idx: 0, updatedAt: Date.now() };
    if (!Array.isArray(cycle.order) || !cycle.order.length) {
      cycle.order = shuffleCityOrder(pool);
      cycle.idx = 0;
    }
    let idx = Number(cycle.idx || 0);
    if (!Number.isFinite(idx) || idx < 0 || idx >= cycle.order.length) idx = 0;
    chosen = String(cycle.order[idx] || pool[0] || '').trim();
    idx += 1;
    if (idx >= cycle.order.length) {
      cycle.order = shuffleCityOrder(pool);
      idx = 0;
    }
    cycle.idx = idx;
    cycle.updatedAt = Date.now();
    m.postCityCycle = cycle;
    return m;
  });
  if (!chosen) throw new Error('pais_sem_cidade_de_postagem');
  return chosen;
}

async function humanTypeText(page, inputHandle, text, {
  minDelayMs,
  maxDelayMs,
  allowTypo = true,
  typoChance = 0.05
} = {}) {
  const payload = String(text || '');
  if (!payload) return;
  return require('./humanTyping').type(page,payload,{allowTypo,typoChance,
    beforeKey:async()=>{if(!await inputHandle.evaluate(el=>document.activeElement===el))throw Error('navigation_input_focus_lost');},
    write:char=>inputHandle.type(char,{delay:0})});
}

// Preenche Título e confere (timings otimizados)
async function preencherTitulo(page, titulo) {
  const inp = await findInputByLabel(page, 'Título', 7000);
  if (!inp) throw new Error('Campo Título não localizado.');
  await inp.click({ clickCount: 3 });
  await require('./uiCadence').pause(page, 120, 220);
  await robeNavigationFlow.typeText(page, inp, titulo);
  await require('./uiCadence').pause(page, 120, 200);
  const val = await page.evaluate(el => el.value, inp);
  if (String(val || '').trim() !== String(titulo).trim()) throw new Error('Falha ao conferir Título (value diferente).');
}

// Preenche Preço sorteado e confere; Avançar/Publicar ficam após Localização.
async function preencherPreco(page, price = 0) {
  if (!Number.isSafeInteger(price) || price < 0) throw Error('robe_price_invalid');
  const matches = value => {
    const txt = String(value || '').replace(/R\$|\s/g, '').trim();
    const parsed = Number(txt.replace(/\./g, '').replace(',', '.'));
    return /\d/.test(txt) && Number.isFinite(parsed) && parsed === price;
  };
  const inp = await findInputByLabel(page, 'Preço', 7000);
  if (!inp) throw new Error('Campo Preço não localizado.');
  await inp.click({ clickCount: 3 });
  await require('./uiCadence').pause(page, 120, 220);
  await robeNavigationFlow.typeText(page, inp, String(price), { valueMatches: matches });
  await require('./uiCadence').pause(page, 100, 180);
  await require('./uiCadence').pause(page, 200, 320);
  const val = await page.evaluate(el => el.value, inp);
  if (!matches(val)) throw new Error(`Preço não ficou "${price}" (value="${val}").`);
}

async function preencherDescricaoItem(page, expectedDescription = null) {
  const el = await findTextareaByLabel(page, 'Descrição', 60000);
  if (!el) return { ok: false, reason: 'no_textarea' };
  const descricao = expectedDescription ?? await descricaoComposer.nextDescription();
  const existing = await page.evaluate(e => String(e.value ?? e.textContent ?? '').trim(), el).catch(() => '');
  if (existing === descricao.trim()) {
    return { ok: true, len: existing.length, catalog: descricaoComposer.FILE, value: descricao, typed: false };
  }

  try { await el.click({ clickCount: 1 }); } catch {}
  await require('./uiCadence').pause(page, 100, 180);
  // limpar
  try { await page.keyboard.down('Control'); await page.keyboard.press('A'); await page.keyboard.up('Control'); } catch {}
  try { await page.keyboard.press('Backspace'); } catch {}
  await require('./uiCadence').pause(page, 50);
  await robeNavigationFlow.typeText(page, el, descricao);
  await require('./uiCadence').pause(page, 120, 220);

  // Confirm the complete selected description, not merely a nonempty textarea.
  const got = await page.evaluate(e => String(e.value ?? e.textContent ?? '').trim(), el).catch(()=> '');
  if (got !== descricao.trim()) return { ok: false, reason: 'desc_value_unconfirmed' };
  return { ok: true, len: got.length, catalog: descricaoComposer.FILE, value: descricao, typed: true };
}

function _normCategory(s) {
  // Normalização robusta para comparar texto do DOM:
  // - remove acentos
  // - unifica hífen/minus e travessões (–/—) para "-"
  // - remove pontuação/duplicidade de espaços
  return String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g,'')
    .replace(/[\u2013\u2014]/g, '-') // – —
    .replace(/[“”"']/g, '')
    .replace(/[^\w\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function _shuffleCopy(arr) {
  const a = Array.isArray(arr) ? arr.slice() : [];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

async function _assertCategoriaApplied(page, alvo) {
  const alvoNorm = _normCategory(alvo);
  return await page.evaluate((alvoNormInner) => {
    const norm = s => (s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim().toLowerCase();
    const inp = document.querySelector('input[aria-label="Categoria"]');
    if (inp && norm(inp.value).includes(alvoNormInner)) return true;
    const lab = Array.from(document.querySelectorAll('label')).find(l=> (l.textContent||'').includes('Categoria'));
    const txt = lab ? (lab.innerText||lab.textContent||'') : '';
    if (norm(txt).includes(alvoNormInner)) return true;
    const lab2 = Array.from(document.querySelectorAll('label[role="combobox"]'))
      .find(l => l.textContent && l.textContent.includes('Categoria'));
    if (!lab2) return false;
    const box = lab2.querySelector('.xjyslct, [class*="xjyslct"]');
    if (!box) return false;
    return norm(box.innerText || '').includes(alvoNormInner);
  }, alvoNorm);
}

// Select a visible option and confirm its value; no keyboard traversal.
async function selecionarCategoriaMoveis(page) {
  return require('./robeCategory').select(page,{
    findCombo:()=>require('./robeCategory').findCombo(page,'Categoria'),
    applied:value=>_assertCategoriaApplied(page,value)
  });
}

const ROBE_CONDICOES = [
  'Novo',
  'Usado - estado de novo',
  'Usado - em boas condições',
  'Usado - em condições razoáveis'
];

async function selecionarCondicaoNovo(page) {
  const fields = require('./robeCategory');
  return fields.select(page,{search:false,field:'condition',
    findCombo:()=>fields.findCombo(page,'Condição'),
    applied:value=>fields.conditionApplied(page,value),candidates:ROBE_CONDICOES
  });
}

// The field, rather than the presence/state of an optional expander, is proof.
async function ensureMaisDetalhesAberto(page, timeout = 90000) {
  await require('./robeFormDetails').ensureField(page, 'Localização', { timeoutMs: timeout, allowNext: true });
  return true;
}

// Validação de localização
async function isLocalizacaoValida(page) {
  return (await page.evaluate(require('./robeLocationReadiness').probe)).valid;
}

// ————————— FAST-LANE: readiness da página “Criar item” —————————
// Fast probe followed by a bounded stable-form wait.
async function waitForCreateItemReady(page, { timeout = 3500 } = {}) {
  return (await require('./composerReadiness').wait(page,{timeoutMs:timeout,vehicle:false})).ok===true;
}

// Exclusions belong to this form. Only a confirmed publication advances the shared cycle.
async function preencherLocalizacao(page, cidade, locationScope = null, { nome, attId } = {}) {
  const okMaisDetalhes = await ensureMaisDetalhesAberto(page, 90000);
  if (!okMaisDetalhes) throw new Error('Não foi possível expandir “Mais detalhes”.');

  const visited = new Set();
  const maxLocationAttempts = 3;
  const scopeOptions = buildLocaisScopeOptions(locationScope);
  let history = null;
  let locationDiagnosticCaptured = false;
  if (nome) {
    try { history = await listingHistory.store(nome).read(); }
    catch (error) { stepLog.appendJSONL(nome, 'robe', { attempt: attId, step: 'listing_history_read_error', reason: String(error.code || error.message) }); }
  }
  const locationReadiness = require('./robeLocationReadiness');
  const cadence = require('./uiCadence');
  const budget = require('./interactionBudget');
  async function tryLocation(location, selectedScope, source) {
    visited.add(location);
    const input = await require('./robeFormDetails').findField(page, 'Localização', { timeoutMs: 15000 });
    try {
      await locationReadiness.replaceQuery(page, input, location);
      await cadence.pause(page, 600, 900);
      const option = await locationReadiness.selectSuggestion(page, input, location);
      if (option.ok) {
        const selection = await locationReadiness.waitSelection(page);
        if (selection.ok) {
          try { await dismissOpenListbox(page); } catch {}
          return { location, value: selection.value, scope: selectedScope, source, method: option.method };
        }
        option.reason = selection.rejected ? 'location_selection_rejected' : selection.error;
      }
      stepLog.appendJSONL(nome, 'robe', { attempt: attId, step: 'location_candidate_skipped',
        city: cidade, location, source, candidateNumber: visited.size, reason: option.reason });
      if (!locationDiagnosticCaptured) {
        locationDiagnosticCaptured = true;
        try {
          const proof = await require('./robeFailureEvidence').read(page);
          stepLog.appendJSONL(nome, 'robe', { attempt: attId, step: 'location_autocomplete_diagnostic', city: cidade, query: location,
            inputs: proof.locationInputs, options: proof.options, listboxes: proof.listboxes });
        } catch (error) { stepLog.appendJSONL(nome, 'robe', { attempt: attId, step: 'location_diagnostic_unavailable', reason: String(error.code || error.name) }); }
      }
      locais.auditFailure?.(cidade, location, option.reason);
    } finally { await input.dispose(); }
    await cadence.pause(page, 120);
    return null;
  }
  // Try the scoped queue, then the whole city. Keep time to verify the city
  // name itself if several suggestions in the queue are unavailable.
  // Once a city has measured clicks, the 80/20 split considers its whole
  // location pool; a preselected neighborhood cannot hide the winning group.
  const cityHasEngagement = (listingHistory.engagedLocations?.(history || [], cidade)?.size || 0) > 0;
  const pools = scopeOptions && !cityHasEngagement ? [scopeOptions, null] : [null];
  for (const pool of pools) {
    while (visited.size < maxLocationAttempts && (visited.has(cidade) || budget.timeout(page, 120_000) === 120_000)) {
      const suggestion = pool
        ? await locais.nextLocationForScope(cidade, { ...pool, exclude: visited, history })
        : await locais.nextLocationForCity(cidade, { exclude: visited, history });
      if (!suggestion.ok || !suggestion.location || visited.has(suggestion.location)) break;
      const result = await tryLocation(suggestion.location, pool ? locationScope : null, pool ? 'scope_queue' : 'city_queue');
      if (result) return result;
    }
  }
  if (visited.size < maxLocationAttempts && !visited.has(cidade)) {
    const result = await tryLocation(cidade, null, 'city_name');
    if (result) return result;
  }
  stepLog.appendJSONL(nome, 'robe', { attempt: attId, step: 'location_attempts_exhausted', city: cidade,
    attempted: visited.size, limit: maxLocationAttempts });
  throw Error('robe_location_candidates_exhausted');
}

async function findFileInputInFrame(frame) {
  if (!frame) return null;
  let handle = null;
  try {
    handle = await frame.evaluateHandle(() => {
      const pick = (root) => {
        if (!root) return null;
        const files = Array.from(root.querySelectorAll?.('input[type="file"]') || []).filter(el => !el.disabled);
        // A CSS selector union uses DOM order, not selector priority: an earlier
        // video input used to win even when a real image input existed.
        const direct = files.find(el => /image|\.(?:jpe?g|png|webp|gif|heic|heif)(?:,|$)/i.test(el.accept || '')) ||
          files.find(el => !String(el.accept || '').trim());
        if (direct) return direct;
        const queue = [];
        if (root.children && root.children.length) {
          for (const el of root.children) queue.push(el);
        } else if (root.documentElement) {
          queue.push(root.documentElement);
        }
        while (queue.length) {
          const el = queue.shift();
          if (!el) continue;
          if (el.tagName === 'INPUT') {
            const t = String(el.type || '').toLowerCase();
            if (t === 'file' && !el.disabled && (!String(el.accept || '').trim() || /image|\.(?:jpe?g|png|webp|gif|heic|heif)(?:,|$)/i.test(el.accept || ''))) return el;
          }
          if (el.shadowRoot) {
            const inside = pick(el.shadowRoot);
            if (inside) return inside;
          }
          if (el.children && el.children.length) {
            for (const c of el.children) queue.push(c);
          }
        }
        return null;
      };
      return pick(document);
    });
    const el = handle && typeof handle.asElement === 'function' ? handle.asElement() : null;
    if (el) return el;
  } catch {}
  try { if (handle && typeof handle.dispose === 'function') await handle.dispose(); } catch {}
  return null;
}

async function findFileInputEverywhere(page) {
  if (!page) return null;
  let input = await findFileInputInFrame(page).catch(()=>null);
  if (input) return input;
  for (const fr of page.frames()) {
    if (!fr || fr === page.mainFrame()) continue;
    input = await findFileInputInFrame(fr).catch(()=>null);
    if (input) return input;
  }
  return null;
}

async function triggerPhotoPickerEverywhere(page) {
  if (!page) return;
  const clickInFrame = async (frame) => {
    try {
      await frame.evaluate(() => {
        const hasPhotoWord = (s) => /(foto|fotos|imagem|imagens|photo|photos|image|images|upload|adicionar fotos|add photos)/i.test(String(s || ''));
        const candidates = Array.from(document.querySelectorAll('label,[role="button"],button,div,span,a'));
        for (const el of candidates) {
          const txt = `${el.innerText || ''} ${el.textContent || ''} ${el.getAttribute?.('aria-label') || ''} ${el.getAttribute?.('title') || ''}`.trim();
          if (!hasPhotoWord(txt)) continue;
          const st = window.getComputedStyle(el);
          if (!st || st.display === 'none' || st.visibility === 'hidden') continue;
          try { el.click(); return; } catch {}
        }
      });
    } catch {}
  };
  await clickInFrame(page).catch(()=>{});
  for (const fr of page.frames()) {
    if (!fr || fr === page.mainFrame()) continue;
    await clickInFrame(fr).catch(()=>{});
  }
}

async function captureCreatePageVitals(page, nome, attId, stage) {
  if (!page) return;
  let snap = null;
  try {
    snap = await page.evaluate(() => {
      const d = document;
      const b = d && d.body;
      const h = d && d.documentElement;
      const bodyStyle = b ? window.getComputedStyle(b) : null;
      const htmlStyle = h ? window.getComputedStyle(h) : null;
      const txt = b ? String((b.innerText || '').trim()) : '';
      return {
        href: String(location.href || ''),
        readyState: String(d && d.readyState || ''),
        visibilityState: String(d && d.visibilityState || ''),
        hidden: !!(d && d.hidden),
        bodyExists: !!b,
        bodyChildCount: b && b.children ? Number(b.children.length || 0) : 0,
        textLen: txt.length,
        textHead: txt.slice(0, 140),
        htmlBg: htmlStyle ? String(htmlStyle.backgroundColor || '') : '',
        bodyBg: bodyStyle ? String(bodyStyle.backgroundColor || '') : '',
        htmlDisplay: htmlStyle ? String(htmlStyle.display || '') : '',
        bodyDisplay: bodyStyle ? String(bodyStyle.display || '') : '',
        htmlVisibility: htmlStyle ? String(htmlStyle.visibility || '') : '',
        bodyVisibility: bodyStyle ? String(bodyStyle.visibility || '') : '',
        viewport: { w: window.innerWidth || 0, h: window.innerHeight || 0 },
        fileInputs: d ? d.querySelectorAll('input[type="file"]').length : 0,
        notificationType: typeof Notification,
        hasNotificationInWindow: ('Notification' in window),
        hasPermissionsApi: !!(navigator && navigator.permissions && typeof navigator.permissions.query === 'function'),
        serviceWorkerControlled: !!(navigator && navigator.serviceWorker && navigator.serviceWorker.controller)
      };
    });
  } catch (e) {
    snap = { evalError: String((e && e.message) || e || '') };
  }
  // #region agent log
  try { provisionAudit.append({ ts: Date.now(), event: 'dbg_create_page_vitals', nome: String(nome || ''), attId: String(attId || ''), stage: String(stage || ''), snap }); } catch {}
  // #endregion
}

async function readCreatePageVitals(page) {
  if (!page) return null;
  try {
    return await page.evaluate(() => {
      const d = document;
      const b = d && d.body;
      const txt = b ? String((b.innerText || '').trim()) : '';
      return {
        href: String(location.href || ''),
        readyState: String(d && d.readyState || ''),
        textLen: txt.length,
        fileInputs: d ? d.querySelectorAll('input[type="file"]').length : 0
      };
    });
  } catch {
    return null;
  }
}

function isCreateFormDegraded(v) {
  if (!v) return true;
  const textLen = Number(v.textLen || 0);
  const fileInputs = Number(v.fileInputs || 0);
  return fileInputs <= 0 || textLen < 120;
}

function isMarketplaceComposerRateLimitMessage(msg) {
  const s = String(msg || '');
  if (!s) return false;
  return /1675004/.test(s) && /useMarketplaceComposerMedianPackageDetailQuery/i.test(s);
}

function installCreatePageForensics(page, nome, attId) {
  if (!page || page.__ctCreateForensicsInstalled) return;
  page.__ctCreateForensicsInstalled = true;
  const state = { console: 0, pageerror: 0, requestfailed: 0, nav: 0, response: 0, runtime: 0, graphql: 0, graphqlReq: 0 };
  const maxEach = 14;
  const can = (k) => {
    state[k] = Number(state[k] || 0) + 1;
    return state[k] <= maxEach;
  };
  const logEvt = (event, data) => {
    // #region agent log
    try { provisionAudit.append({ ts: Date.now(), event, nome: String(nome || ''), attId: String(attId || ''), data: data || null }); } catch {}
    // #endregion
  };
  try {
    page.on('pageerror', (err) => {
      if (!can('pageerror')) return;
      const msg = String((err && err.message) || err || '');
      const stack = String((err && err.stack) || '').slice(0, 500);
      const name = String((err && err.name) || '');
      logEvt('dbg_create_page_pageerror', { message: msg.slice(0, 300), name: name.slice(0, 80), stack });
    });
  } catch {}
  try {
    page.on('console', (m) => {
      if (!can('console')) return;
      const type = String((m && m.type && m.type()) || '');
      const text = String((m && m.text && m.text()) || '');
      if (!/error|warning|assert/i.test(type) && !/chunk|react|marketplace|exception|error/i.test(text)) return;
      logEvt('dbg_create_page_console', { type, text: text.slice(0, 340) });
    });
  } catch {}
  try {
    page.on('requestfailed', (req) => {
      if (!can('requestfailed')) return;
      const url = String((req && req.url && req.url()) || '');
      const type = String((req && req.resourceType && req.resourceType()) || '');
      const err = req && req.failure ? req.failure() : null;
      const em = err && err.errorText ? String(err.errorText) : '';
      if (!/script|xhr|fetch|document/i.test(type)) return;
      logEvt('dbg_create_page_requestfailed', { type, url: url.slice(0, 300), errorText: em.slice(0, 120) });
    });
  } catch {}
  try {
    page.on('framenavigated', (frame) => {
      if (!frame || frame !== page.mainFrame() || !can('nav')) return;
      const url = String((frame && frame.url && frame.url()) || '');
      logEvt('dbg_create_page_mainframe_nav', { url: url.slice(0, 300) });
    });
  } catch {}
  try {
    page.on('response', (resp) => {
      if (!can('response')) return;
      const status = Number((resp && resp.status && resp.status()) || 0);
      if (!status || status < 400) return;
      const req = resp && resp.request ? resp.request() : null;
      const type = String((req && req.resourceType && req.resourceType()) || '');
      if (!/script|xhr|fetch|document/i.test(type)) return;
      const url = String((resp && resp.url && resp.url()) || '');
      logEvt('dbg_create_page_response_error', { status, type, url: url.slice(0, 300) });
    });
  } catch {}
  try {
    page.on('response', async (resp) => {
      if (!can('graphql')) return;
      const req = resp && resp.request ? resp.request() : null;
      const type = String((req && req.resourceType && req.resourceType()) || '');
      if (!/xhr|fetch/i.test(type)) return;
      const url = String((resp && resp.url && resp.url()) || '');
      if (!/\/api\/graphql\//i.test(url)) return;
      const status = Number((resp && resp.status && resp.status()) || 0);
      let raw = '';
      try { raw = String(await resp.text()); } catch {}
      if (!raw || !/1675004|useMarketplaceComposerMedianPackageDetailQuery/i.test(raw)) return;
      let code = null;
      let message = '';
      let operation = '';
      try {
        const parsed = JSON.parse(raw);
        const getFirstErr = (obj) => {
          if (!obj) return null;
          if (Array.isArray(obj)) {
            for (const it of obj) {
              const hit = getFirstErr(it);
              if (hit) return hit;
            }
            return null;
          }
          if (obj && Array.isArray(obj.errors) && obj.errors.length) return obj.errors[0];
          if (obj && obj.error) return obj.error;
          return null;
        };
        const err = getFirstErr(parsed);
        if (err && typeof err === 'object') {
          code = (err.code != null) ? String(err.code) : (err.error_code != null ? String(err.error_code) : null);
          message = String(err.message || err.summary || '').slice(0, 260);
          operation = String(err.error_user_title || err.error_user_msg || '').slice(0, 160);
        }
      } catch {}
      logEvt('dbg_create_page_graphql_rate_payload', {
        status,
        type,
        url: url.slice(0, 300),
        code: code || null,
        message: message || null,
        operation: operation || null,
        bodyReadable: !!raw,
        bodyLen: Number((raw && raw.length) || 0),
        matched1675004: /1675004/.test(raw),
        matchedComposerOp: /useMarketplaceComposerMedianPackageDetailQuery/i.test(raw)
      });
    });
  } catch {}
  try {
    page.on('request', (req) => {
      if (!can('graphqlReq')) return;
      const url = String((req && req.url && req.url()) || '');
      if (!/\/api\/graphql\//i.test(url)) return;
      const type = String((req && req.resourceType && req.resourceType()) || '');
      if (!/xhr|fetch/i.test(type)) return;
      const method = String((req && req.method && req.method()) || '');
      let postData = '';
      try { postData = String((req && req.postData && req.postData()) || ''); } catch {}
      if (!/MarketplaceComposer|useMarketplaceComposerMedianPackageDetailQuery|doc_id|fb_api_req_friendly_name/i.test(postData)) return;
      const opMatch = postData.match(/(?:fb_api_req_friendly_name|operationName)=([^&]+)/i);
      const docMatch = postData.match(/doc_id=([0-9]+)/i);
      const varsMatch = postData.match(/variables=([^&]+)/i);
      let op = '';
      let varsHead = '';
      try { op = opMatch ? decodeURIComponent(String(opMatch[1] || '')) : ''; } catch {}
      try { varsHead = varsMatch ? decodeURIComponent(String(varsMatch[1] || '')).slice(0, 200) : ''; } catch {}
      logEvt('dbg_create_page_graphql_request', {
        method,
        type,
        url: url.slice(0, 300),
        operation: op.slice(0, 140) || null,
        docId: docMatch ? String(docMatch[1] || '') : null,
        hasComposerMarker: /useMarketplaceComposerMedianPackageDetailQuery/i.test(postData),
        postDataLen: postData.length,
        varsHead
      });
    });
  } catch {}
  try {
    const fnName = `__ctCreateForensicsEmit_${String(attId || 'na').replace(/[^a-zA-Z0-9_]/g, '_')}`;
    if (!page[fnName]) {
      page[fnName] = true;
      page.exposeFunction(fnName, (payload) => {
        if (!can('runtime')) return;
        const data = (payload && typeof payload === 'object') ? payload : null;
        logEvt('dbg_create_page_runtime_error', data);
        const msg = String((data && data.message) || '');
        if (isMarketplaceComposerRateLimitMessage(msg)) {
          page.__ctMarketplaceComposerRateLimited = {
            ts: Date.now(),
            code: '1675004',
            message: msg.slice(0, 280)
          };
          logEvt('dbg_create_page_rate_limit_detected', {
            code: '1675004',
            op: 'useMarketplaceComposerMedianPackageDetailQuery',
            message: msg.slice(0, 280)
          });
        }
      }).catch(() => {});
      page.evaluateOnNewDocument((name) => {
        try {
          const emit = (kind, payload) => {
            try {
              const fn = window[name];
              if (typeof fn === 'function') fn({ kind, ...(payload || {}) });
            } catch {}
          };
          window.addEventListener('error', (e) => {
            const message = String((e && e.message) || '');
            const filename = String((e && e.filename) || '');
            const lineno = Number((e && e.lineno) || 0);
            const colno = Number((e && e.colno) || 0);
            const stack = String((e && e.error && e.error.stack) || '').slice(0, 500);
            emit('window_error', { message: message.slice(0, 300), filename: filename.slice(0, 260), lineno, colno, stack });
          }, true);
          window.addEventListener('unhandledrejection', (e) => {
            const reason = (e && e.reason);
            const msg = typeof reason === 'string'
              ? reason
              : String((reason && reason.message) || reason || '');
            const stack = String((reason && reason.stack) || '').slice(0, 500);
            emit('unhandledrejection', { message: msg.slice(0, 300), stack });
          }, true);
        } catch {}
      }, fnName).catch(() => {});
    }
  } catch {}
}

async function installCreatePageGraphqlRateGuard(page, nome, attId) {
  if (!page || page.__ctGraphqlRateGuardInstalled) return;
  page.__ctGraphqlRateGuardInstalled = true;
  try {
    if (!page._ctRateGuardInterceptionEnabled) {
      await page.setRequestInterception(true);
      page._ctRateGuardInterceptionEnabled = true;
    }
  } catch {}
  const safeContinue = (req) => {
    try { req.continue(); } catch {}
  };
  try {
    page.on('request', (req) => {
      try {
        const url = String((req && req.url && req.url()) || '');
        const method = String((req && req.method && req.method()) || '');
        if (!/\/api\/graphql\//i.test(url) || method !== 'POST') return safeContinue(req);
        const postData = String((req && req.postData && req.postData()) || '');
        const isComposerMedianQuery =
          /useMarketplaceComposerMedianPackageDetailQuery/i.test(postData) ||
          /doc_id=9336866166424067/i.test(postData);
        if (!isComposerMedianQuery) return safeContinue(req);
        // #region agent log
        try {
          provisionAudit.append({
            ts: Date.now(),
            event: 'dbg_create_page_graphql_rate_guard_stubbed',
            nome: String(nome || ''),
            attId: String(attId || ''),
            data: { url: url.slice(0, 260), method: String(method || ''), postDataLen: Number(postData.length || 0) }
          });
        } catch {}
        // #endregion
        try {
          req.respond({
            status: 200,
            contentType: 'application/json; charset=utf-8',
            body: JSON.stringify({ data: {} })
          });
          return;
        } catch {}
        return safeContinue(req);
      } catch {
        return safeContinue(req);
      }
    });
  } catch {}
}

// —————— NOVA FUNÇÃO: Abertura robusta da página de criação com retries ——————
async function navigateBeforeDirectForm(page, action, nome, baseAttId) {
  const session=page.browser?.().__ctUnifiedDirect;
  if(!session)return action({});
  if(session.ui.pending())await session.ui.checkpoint();
  try{return await action({allowed:()=>session.ui.pending()===0});}
  catch(error){
    if(error.code!=='navigation_scope_lost'||!session.ui.pending())throw error;
    await session.ui.checkpoint();
    stepLog.appendJSONL(nome,'robe',{attempt:baseAttId,step:'pre_navigation_yielded_to_reply'});
    await page.goto('https://www.facebook.com/marketplace/create/item',{waitUntil:'domcontentloaded',timeout:120000});
    return {flow:'reply_priority',fallback:false};
  }
}
async function openCreateItemPageRobust(browser, nome, coords, baseAttId, evidence = {}) {
  return await connectLane.withHeavyNav({ kind: 'robe_create', nome }, async () => {
  let lastError = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    if (Date.now() >= (evidence.cycleDeadline || Infinity)) throw Error('robe_cycle_watchdog');
    let p = null;
    let gatewayResolved = null;
    try {
      // #region agent log
      try { provisionAudit.append({ ts: Date.now(), event: 'dbg_robe_open_create_attempt', nome: String(nome || ''), attempt: Number(attempt || 0), baseAttId: String(baseAttId || '') }); } catch {}
      // #endregion
      // Protect the bounded navigation from the blank-page reaper.
      armBlankSuppress(browser, nome, robeNavigationFlow.ROUTE_BUDGET_MS);

      if (browser && browser.__ctRobeRail) {
        p = await require('./robeRail').soleCreatePage(browser, nome);
      } else {
        p = await newPageDaConta(browser, nome, { source: 'robe_create' });
      }
      evidence.watchWorkPage?.(p);
      await ensureXPathPolyfill(p);
      try {
        const manifest = await manifestStore.read(nome);
        gatewayResolved = gatewayProxy.resolveProxyForProfile({ profileName: nome, manifest });
        if (!browser.__ctUnifiedDirect && gatewayProxy.isStrictProxyRequired() && (!gatewayResolved || gatewayResolved.enabled !== true)) {
          const reason = String(gatewayResolved && gatewayResolved.reason || "proxy_unresolved").trim() || "proxy_unresolved";
          throw new Error(`gateway_proxy_required:${reason}`);
        }
        try {
          const slot = gatewayResolved && gatewayResolved.slot ? gatewayResolved.slot : null;
          provisionAudit.append({
            ts: Date.now(),
            event: 'dbg_robe_open_create_proxy_resolved',
            nome: String(nome || ''),
            attempt: Number(attempt || 0),
            slotId: slot ? String(slot.slotId || '') : null,
            zone: slot ? String(slot.zone || '') : null,
            ipCurrent: slot ? String(slot.ipCurrent || '') : null
          });
        } catch {}
      } catch (e) {
        const em = String((e && e.message) || e || '');
        if (/gateway_proxy_required:/i.test(em)) throw e;
      }
      stepLog.appendJSONL(nome, 'robe', { attempt: baseAttId, step: 'goto_create', try: attempt });
      if (attempt <= 2 && evidence.batchContinue) {
        evidence.route = await navigateBeforeDirectForm(p,options=>robeNavigationFlow.continueBatch(p, { ...options,onEvent: row => stepLog.appendJSONL(nome, 'robe', { attempt: baseAttId, ...row }) }),nome,baseAttId);
      } else if (attempt <= 2 && evidence.preNavigation !== false) {
        evidence.route = await navigateBeforeDirectForm(p,options=>robeNavigationFlow.prePublish(p, { ...options,
          onEvent: row => stepLog.appendJSONL(nome, 'robe', { attempt: baseAttId, ...row })
        }),nome,baseAttId);
      } else {
        evidence.route = evidence.preNavigation === false ? { direct: true, flow: 7, fallback: false } : { retry: true, flow: evidence.route?.flow };
        // A real navigation retry goes straight to the composer, never replays browsing.
        await p.goto('https://www.facebook.com/marketplace/create/item', { waitUntil: 'domcontentloaded', timeout: 120000 });
      }
      await captureCreatePageVitals(p, nome, baseAttId, `open_create_attempt_${attempt}_after_goto`);
      // MKT Desativado (URL-gated create) — antes de LR/compose
      // Contrato: fecha aba create (economia) → throw → worker marca pill + humano na aba 0.
      try {
        const md = await detectMarketplaceDisabled(p).catch(() => ({ disabled: false }));
        if (md && md.disabled === true) {
          try {
            provisionAudit.append({
              ts: Date.now(),
              event: 'dbg_robe_open_create_marketplace_disabled',
              nome: String(nome || ''),
              attempt: Number(attempt || 0),
              reason: String(md.reason || ''),
              url: (typeof p.url === 'function') ? String(p.url() || '') : '',
              closeCreateTab: true
            });
          } catch {}
          try { await safeClosePage(p); } catch {}
          throw makeRobeMarketplaceDisabledError(md);
        }
      } catch (e) {
        if (e && e.ROBE_MARKETPLACE_DISABLED === true) throw e;
      }
      // Guardrail: se create/item redirecionar para fluxo de login, sinalizar erro semântico de Robe.
      try {
        const lrNow = await detectLoginRequired(p).catch(() => ({ loginRequired: false }));
        if (lrNow && lrNow.loginRequired === true) {
          const rr = String((lrNow && lrNow.reason) || '').toLowerCase();
          if (rr === 'probe_failed' || rr.startsWith('probe_failed')) {
            try {
              provisionAudit.append({
                ts: Date.now(),
                event: 'dbg_robe_open_create_probe_failed_retry',
                nome: String(nome || ''),
                attempt: Number(attempt || 0),
                reason: String(lrNow.reason || ''),
                source: String(lrNow.domain || ''),
                url: (typeof p.url === 'function') ? String(p.url() || '') : ''
              });
            } catch {}
            if (attempt < 3) throw makeRobeProbeFailedError('open_create_retry');
            throw makeRobeProbeFailedError('open_create_abort');
          }
          try {
            provisionAudit.append({
              ts: Date.now(),
              event: 'dbg_robe_open_create_login_required',
              nome: String(nome || ''),
              attempt: Number(attempt || 0),
              reason: String(lrNow.reason || ''),
              source: String(lrNow.domain || ''),
              url: (typeof p.url === 'function') ? String(p.url() || '') : ''
            });
          } catch {}
          throw makeRobeLoginRequiredError(lrNow);
        }
      } catch (e) {
        if (e && (e.ROBE_LOGIN_REQUIRED === true || e.ROBE_PROBE_FAILED === true)) throw e;
      }
      // Create já em URL real: libera suppress para o killer limpar órfãs sem esperar fim do Robe.
      clearBlankSuppress(browser, nome);
      // #region agent log
      try { provisionAudit.append({ ts: Date.now(), event: 'dbg_robe_open_create_success', nome: String(nome || ''), attempt: Number(attempt || 0), url: (typeof p.url === 'function') ? String(p.url() || '') : '' }); } catch {}
      // #endregion
      return p; // sucesso
    } catch (e) {
      // MKT: aba create já fechada acima (ou fecha aqui se sobrou). Login: mantém aba p/ remediação.
      if (e && e.ROBE_MARKETPLACE_DISABLED === true) {
        try { await safeClosePage(p, { nome, reason: 'open_create_mkt_disabled' }); } catch {}
        clearBlankSuppress(browser, nome);
        try { await sweepAboutBlankPages(browser, { nome }); } catch {}
        throw e;
      }
      if (e?.code === 'navigation_restricted' || e?.ROBE_LOGIN_REQUIRED === true) {
        clearBlankSuppress(browser, nome);
        throw e;
      }
      lastError = e;
      const msg = (e && e.message) ? e.message : String(e);
      // #region agent log
      try { provisionAudit.append({ ts: Date.now(), event: 'dbg_robe_open_create_error', nome: String(nome || ''), attempt: Number(attempt || 0), error: String(msg || '') }); } catch {}
      // #endregion
      try { await safeClosePage(p, { nome, reason: 'open_create_retry_close' }); } catch {}
      // Em falha desta tentativa, libera suppress cedo para o killer poder limpar residual.
      clearBlankSuppress(browser, nome);
      try { await sweepAboutBlankPages(browser, { nome }); } catch {}
      if (isChromeProtocolSickError(msg)) {
        try { e.CHROME_SICK = true; } catch {}
        lastError = e;
        break;
      }
      if (/ERR_TUNNEL_CONNECTION_FAILED|ERR_PROXY_CONNECTION_FAILED|ERR_CONNECTION_TIMED_OUT|Navigation timeout|timed out|Network\.enable|Protocol error/i.test(msg)) {
        try {
          const sid = String(gatewayResolved && gatewayResolved.slot && gatewayResolved.slot.slotId || '').trim();
          if (gatewayResolved && gatewayResolved.enabled === true) {
            await gatewayProxy.reportProxyIssue({
              resolved: gatewayResolved,
              reason: 'robe_open_create_tunnel_failed',
              context: {
                stage: 'open_create',
                attempt: Number(attempt || 0),
                slotId: sid || null,
                error: String(msg || '').slice(0, 220)
              }
            });
          }
        } catch {}
        if (attempt < 3) {
          // Reativa suppress só para a próxima tentativa (goto create)
          armBlankSuppress(browser, nome, 150_000);
          await require('./uiCadence').wait({browser:()=>browser},jitter(3000,8000));
          continue;
        }
      }
      if (e && e.ROBE_PROBE_FAILED === true) {
        armBlankSuppress(browser, nome, 150_000);
        await require('./uiCadence').wait({browser:()=>browser},jitter(3000,8000));
        continue; // retry da ação sem classificar como login_required
      }
      if (/detached|Target closed|Execution context was destroyed|Protocol error.*Target closed/i.test(msg)) {
        armBlankSuppress(browser, nome, 150_000);
        await require('./uiCadence').wait({browser:()=>browser},jitter(3000,8000));
        continue; // retry
      }
      throw e;
    }
  }
  clearBlankSuppress(browser, nome);
  try { await sweepAboutBlankPages(browser, { nome }); } catch {}
  stepLog.appendJSONL(nome, 'robe', { attempt: baseAttId, step: 'goto_create_fail', err: (lastError && lastError.message) || String(lastError) });
  if (lastError && lastError.CHROME_SICK === true) throw lastError;
  throw new Error('nav_create_timeout');
  });
}

// —————— NOVO: Rotina publicação e fechamento 5s como solicitado ——————
// *** SUBSTITUÍDA PELO NOVO FLUXO ABAIXO ***

// ——— NOVO: Pós-publicação ultra-rápido com detecção de “painel/listagem” ———
async function isSellerListOrDashboard(page) {
  try {
    const url = page.url() || '';
    if (/\/marketplace\/you\b|\/marketplace\/\?ref=marketplace_page_selling_chip/.test(url)) return true;
    const hit = await page.evaluate(() => {
      const txt = (sel) => {
        const el = document.querySelector(sel);
        return (el && (el.innerText || el.textContent || '') || '').trim().toLowerCase();
      };
      const h1 = txt('h1');
      const h2 = txt('h2');
      const nav = document.querySelector('a[href*="/marketplace/you/selling/"], a[href*="/marketplace/you/dashboard/"]');
      const seller = /venda|seus classificados|painel do vendedor|seller|dashboard/i;
      return seller.test(h1) || seller.test(h2) || !!nav;
    });
    return !!hit;
  } catch { return false; }
}

// Espera curta pós-publicação com heurística “painel/listagem” + popup
async function waitAndCloseAfterPublishSmart(page, { hardMaxMs = 3000, popupExtraMs = 2500, sawPopupRef = { value: false } } = {}) {
  const start = Date.now();
  while ((Date.now() - start) < hardMaxMs) {
    if (sawPopupRef.value) {
      await sleep(popupExtraMs);
      break;
    }
    if (await isSellerListOrDashboard(page)) break;
    await sleep(100);
  }
  await safeClosePage(page);
}

// --------- SUBSTITUÍDA PELO NOVO FLUXO SINGLE SUBMIT BOOT MILITAR ---------
async function publicarEFechar5s(page) {
  let submitted = false;
  let steps = 0;

  // 1) Avança etapas até aparecer “Publicar”
  for (let i = 0; i < 12; i++) {
    steps++;
    const btnPub = await findEnabledButton(page, 'Publicar', 500);
    if (btnPub) {
      try {
        await btnPub.click();
        submitted = true;
      } catch {}
      break; // NUNCA clica "Publicar" mais de uma vez
    }
    const btnAv = await findEnabledButton(page, 'Avançar', 500);
    if (btnAv) {
      try { await btnAv.click(); } catch {}
      await sleep(400);
      continue;
    }
    // Nem Avançar nem Publicar => pequena espera e revalida mais uma vez
    await sleep(250);
  }

  if (!submitted) return false;

  // 2) Espera o “sumiço”/desabilitação de "Publicar" (até 15s)
  const hidden = await page.waitForFunction(() => {
    const spans = Array.from(document.querySelectorAll('span'));
    const btnSpan = spans.find(s => (s.innerText || '').trim() === 'Publicar');
    if (!btnSpan) return true;
    const host = btnSpan.closest('div[role="button"],button');
    if (!host) return true;
    const disabled = host.getAttribute('aria-disabled') === 'true' || host.getAttribute('tabindex') === '-1';
    const style = window.getComputedStyle(host);
    const visible = style && style.visibility !== 'hidden' && style.display !== 'none';
    return (!visible) || disabled;
  }, { timeout: 15000 }).catch(() => false);

  // 3) Não fechar a página aqui; confirmação será feita por heurísticas externas
  return true;
}

// --------------------------------------------------
// GUARD: Armezenamento RAM/Status/Antiflood Backoff/FROZEN/Logging guard rails
// (Removido: robeMeta e população a partir do manifest; controle de estado local não é mais utilizado)

// --------------------------------------------------

async function waitPublishedEvidence(page, titulo, {maxMs=15000}={}) {
  const t0 = Date.now();
  while (Date.now()-t0 < maxMs) {
    try {
      const ok = await page.evaluate((t) => {
        const norm = s => (s||'').toLowerCase();
        const txts = Array.from(document.querySelectorAll('div, span, h1, h2')).slice(0, 400).map(el => norm(el.innerText || el.textContent || ''));
        if (txts.some(s => s.includes('sua publicação') && s.includes('foi concluída'))) return true;
        if (txts.some(s => s.includes('anúncio') && s.includes('publicado'))) return true;
        return false;
      }, titulo);
      if (ok) return true;
    } catch {}
    await sleep(300);
  }
  return false;
}

async function verifyOnSellerByTitle(page, titulo, { timeout = 20000, listingId = null, returnDetails = false } = {}) {
  const unavailable = reason => returnDetails ? { found: false, reason } : false;
  try {
    if (!/^\/marketplace\/you\/selling(?:\/|$)/.test(new URL(page.url()).pathname)) return unavailable('not_natural_selling_page');
    const baseline = page.__ctRobePublishManifest;
    if (!listingId && baseline?.available !== true) return unavailable('seller_manifest_unavailable');
    const until = Date.now() + Math.max(1, Math.min(20000, Number(timeout) || 20000));
    while (Date.now() < until) {
      const exact = listingId || await page.evaluate((title, knownIds) => {
        const normalize = s => String(s || '').normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();
        const known = new Set(knownIds); let visited = 0, found = null;
        function visit(node, depth) {
          if (!node || typeof node !== 'object' || depth > 35 || ++visited > 80000 || found) return;
          if (node.is_viewer_seller === true && /^\d{5,}$/.test(String(node.id || '')) && !known.has(String(node.id)) &&
              normalize(node.marketplace_listing_title || node.title || node.name) === normalize(title)) found = String(node.id);
          if (!found) for (const value of Object.values(node)) visit(value, depth + 1);
        }
        for (const script of document.scripts) {
          try { visit(JSON.parse(script.textContent), 0); } catch {}
          if (found) break;
        }
        return found;
      }, titulo, baseline?.listingIds || []).catch(() => null);
      if (exact) {
        const state = await require('./robePublishEvidence').readSellerListingState(page, exact, { titleMatch: !listingId });
        if (state?.found) return returnDetails ? state : state.active === true;
      }
      if (Date.now() < until) await sleep(Math.min(500, until - Date.now()));
    }
    return unavailable('seller_title_unconfirmed');
  } catch { return unavailable('seller_read_failed'); }
}

async function resolveCurrentPublication(page, titulo, graphql, transport) {
  if (transport?.hasErrors || graphql?.preexisting) return null;
  const known = page.__ctRobePublishManifest?.listingIds || [];
  const transportIds = transport?.creationConfirmed ? (transport.listingIds || []) : [];
  const ids = [...transportIds, ...(graphql?.ok ? graphql.listingIds || [] : [])].filter(id => /^\d{5,}$/.test(String(id)) && !known.includes(String(id)));
  if (ids.length) return { listingId: String(ids[0]), confirmation: transportIds.includes(ids[0]) ? 'graphql_transport' : 'graphql' };
  if (!graphql?.creationAcknowledged && !transport?.creationAcknowledged) return null;
  const state = await verifyOnSellerByTitle(page, titulo, { timeout: 1000, returnDetails: true });
  return state?.found && state.ownListing && state.listingId ? { listingId: state.listingId, confirmation: 'creation_ack_and_fresh_current_seller' } : null;
}

// Constantes de thresholds para publicação (PUBLISH_*)
// Ajustáveis via .env
const PUBLISH_OVERLAY_WATCH_MS   = parseInt(process.env.PUBLISH_OVERLAY_WATCH_MS   || '20000', 10); // 20s
const PUBLISH_SUCCESS_ROUTE_MS   = parseInt(process.env.PUBLISH_SUCCESS_ROUTE_MS   || '15000', 10); // 15s
// This bounds response-body reading only, not the entire form/upload lifecycle.
const PUBLISH_RESPONSE_READ_TIMEOUT_MS = Math.max(1000, Math.min(120000, Number(process.env.PUBLISH_RESPONSE_READ_TIMEOUT_MS || 25000) || 25000));
const PUBLISH_DWELL_MS = 8000; // 8 segundos inegociáveis para quarentena anti-falso-positivo

// Helpers novos para rota estável e watcher GraphQL
async function waitForSellerRouteStable(page, { timeoutMs = PUBLISH_SUCCESS_ROUTE_MS, stableMs = 600 } = {}) {
  const start = Date.now();
  let firstTrue = 0;
  while (Date.now() - start < timeoutMs) {
    try {
      const ok = await page.evaluate(() =>
        /marketplace\/(you\/selling|profile|you\/dashboard)/.test(location.pathname)
      );
      if (ok) {
        if (!firstTrue) firstTrue = Date.now();
        if (Date.now() - firstTrue >= stableMs) return true;
      } else {
        firstTrue = 0;
      }
    } catch {}
    await sleep(150);
  }
  return false;
}

function setupGraphqlPublishWatcher(page) {
  let resolve, settled = false, armed = false, latest = null, closed = false;
  const pending = new Set(), reading = new Set(), cooled = new Set(), failed = new Set(), cooldowns = new Map(), bodyReads = new Map();
  const matches = req => {
    try {
      const url = new URL(req.url());
      return (url.hostname === 'facebook.com' || url.hostname.endsWith('.facebook.com')) &&
        /(api\/graphql|ajax\/bulk)/i.test(url.pathname) && req.method() === 'POST' &&
        require('./mobilePublishProxy').isPublishMarked({ postData: req.postData() || '', headers: req.headers() });
    } catch { return false; }
  };
  const release = req => { if (cooled.has(req) && !reading.has(req)) { pending.delete(req); cooled.delete(req); failed.delete(req); } };
  const onRequest = req => { if (!closed && armed && matches(req)) pending.add(req); };
  const onFinished = req => {
    if (closed || !pending.has(req) || cooldowns.has(req)) return;
    cooldowns.set(req, setTimeout(() => { cooldowns.delete(req); cooled.add(req); release(req); }, 250));
  };
  const onFailed = req => { if (pending.has(req)) { failed.add(req); onFinished(req); } };
  const promise = new Promise(r => resolve = r);
  const onResp = async res => {
    let req, bodyTimer;
    try {
      req = res.request();
      if (closed || !armed || !pending.has(req) || !matches(req) || res.status() < 200 || res.status() >= 300) return;
      reading.add(req);
      const canceledRead = new Promise((_, reject) => { bodyReads.set(req, { cancel: () => reject(Error('graphql_watcher_closed')) }); });
      const body = await Promise.race([res.text(), new Promise((_, reject) => {
        bodyTimer = setTimeout(() => reject(Error('graphql_body_read_timeout')), PUBLISH_RESPONSE_READ_TIMEOUT_MS);
        bodyReads.get(req).timer = bodyTimer;
      }), canceledRead]);
      const summary = require('./robePublishEvidence').summarizeResponse(body);
      if (closed || failed.has(req) || !summary.creationAcknowledged || (settled && !latest?.indeterminate)) return;
      const known = page.__ctRobePublishManifest?.listingIds || [];
      const listingIds = (summary.creationListingIds || []).filter(id => !known.includes(id));
      settled = true;
      latest = { ok: listingIds.length > 0, listingIds, creationAcknowledged: true,
        preexisting: summary.creationListingIds?.length > 0 && listingIds.length === 0 };
      resolve(latest);
    } catch (error) {
      if (!closed && !settled && pending.has(req) && reading.has(req)) {
        settled = true;
        latest = { ok: false, listingIds: [], creationAcknowledged: false, indeterminate: true, reason: error?.message === 'graphql_body_read_timeout' ? error.message : 'graphql_body_read_failed' };
        resolve(latest);
      }
    } finally { clearTimeout(bodyTimer); if (req) { bodyReads.delete(req); reading.delete(req); release(req); } }
  };
  page.on('request', onRequest); page.on('response', onResp);
  page.on('requestfinished', onFinished); page.on('requestfailed', onFailed);
  return {
    promise, arm: () => { armed = true; }, peek: () => latest, pending: () => pending.size > 0,
    async wait(timeoutMs = 2500) {
      if (latest && !latest.indeterminate) return latest;
      let timer;
      try { return await Promise.race([promise, new Promise(done => { timer = setTimeout(() => done(null), timeoutMs); })]); }
      finally { clearTimeout(timer); }
    },
    cleanup: () => {
      closed = true;
      try { page.off('response', onResp); page.off('request', onRequest); page.off('requestfinished', onFinished); page.off('requestfailed', onFailed); } catch {}
      for (const timer of cooldowns.values()) clearTimeout(timer);
      for (const read of bodyReads.values()) { clearTimeout(read.timer); read.cancel(); }
      bodyReads.clear();
      cooldowns.clear(); pending.clear(); reading.clear(); cooled.clear(); failed.clear();
    }
  };
}

// SUBSTITUI publicarEFechar5s! NÃO remova publish/verify/etc, só troque a chamada!
async function publishAndWatch(page, titulo, nome, { watchOverlayMs = PUBLISH_OVERLAY_WATCH_MS } = {}) {
  if (typeof page.isClosed === 'function' && page.isClosed()) {
    return { ok: false, reason: 'page_closed_early' };
  }
  // 1) Arme sentinela de overlay ANTES de clicar em Publicar
  try {
    if (!page.isClosed || !page.isClosed()) {
      await attachLimitOverlaySentinel(page);
    } else {
      return { ok: false, reason: 'page_closed_early' };
    }
  } catch (e) {
    return { ok: false, reason: 'page_session_closed' };
  }

  // 2) Watcher de GraphQL só como sinal — nunca valida sucesso antes do dwell
  try { require('./robePublishEvidence').setManifestBaseline(page, await manifestStore.read(nome)); }
  catch { require('./robePublishEvidence').setManifestBaseline(page, null); }
  const gql = setupGraphqlPublishWatcher(page);
  try {
  const rail = page.browser && page.browser().__ctRobeRail;
  let publishByteBaseline = null;
  stepLog.appendJSONL(nome, 'robe', { step: 'exact_btn_flow_start' });
  let flowRes;
  let proved = null;
  try {
    flowRes = await clickFlowExactRetry(page, nome, {
      maxSteps: 24,
      publishMaxRetries: 3,
      onBeforePublish: async () => {
        if (gql.peek()) return { confirmed: true };
        if (gql.pending()) return { pending: true };
        if (!rail) return;
        proved = await rail.armAndProve(page);
        if (!proved || proved.ok !== true) {
          const err = new Error('proxy_mobile_unavailable:' + String(proved?.error || proved?.reason || 'unknown'));
          err.PROXY_PUBLISH = true;
          throw err;
        }
      },
      onPublishClick: async () => {
        gql.arm();
        if(rail?.direct)publishByteBaseline=0;
        if (rail && typeof rail.bytesToProxy === 'function') publishByteBaseline = rail.bytesToProxy();
        if (rail && typeof rail.markPublishClick === 'function') await rail.markPublishClick();
        return { confirmed: !!gql.peek(), pending: gql.pending() };
      }
    });
  } catch (e) {
    // A stale button can fail readiness after the server already created the
    // listing. Reconcile only a fresh creation acknowledgement from this turn;
    // a seller route, HTTP 200 or matching title alone is never sufficient.
    if (publishByteBaseline !== null) {
      try {
        const graphql = gql.peek() || (gql.pending() ? await gql.wait(2500) : null);
        const publicationProof = await resolveCurrentPublication(page, titulo, graphql, null);
        if (publicationProof) {
          let transport = null;
          try { if (rail?.waitPublishTransport) transport = await rail.waitPublishTransport(); }
          catch (ledgerError) { stepLog.appendJSONL(nome, 'robe', { step: 'publication_reconciliation_ledger_warning', error: String(ledgerError.message || ledgerError).slice(0, 180) }); }
          stepLog.appendJSONL(nome, 'robe', { step: 'publish_reconciled_after_ui_change', listingId: publicationProof.listingId,
            confirmation: publicationProof.confirmation, uiError: String(e.message || e).slice(0, 180), transportConfirmed: transport?.creationConfirmed === true });
          const retained = typeof rail?.withStage === 'function';
          if (rail && !retained) try { await rail.destroy({ killFirst: true }); } catch {}
          return { ok: true, reason: 'creation_confirmed_after_ui_change', publishClicked: true,
            proxySent: !!(rail && !rail.direct && proved?.ok === true), nativePublicationEvidence: true,
            confirmation: publicationProof.confirmation, listingId: publicationProof.listingId,
            robeClosed: !!(rail && !retained), bytes: 0, asn: proved?.asn || null, ip: proved?.ip || null };
        }
      } catch (reconcileError) {
        stepLog.appendJSONL(nome, 'robe', { step: 'publication_reconciliation_unavailable', error: String(reconcileError.message || reconcileError).slice(0, 180) });
      }
    }
    gql.cleanup();
    if (rail && rail.backToDirect) {
      try { await rail.backToDirect(); } catch {}
    }
    if(publishByteBaseline!==null)e.publicationUncertain=true;
    throw e;
  }
  if (rail && flowRes && flowRes.publishClicked === true && proved && proved.ok === true) {
    const left = rail.direct ? {ok:true,bytes:0} : await waitPublishLeftProxy(rail, publishByteBaseline);
    let transport,publicationProof=null,confirmationAttempts=0;
    // A click is never replayed to recover an unread/late response. Re-read the
    // same operation and naturally displayed result before declaring failure.
    for(let check=1;check<=5;check++){
      const checkStartedAt=Date.now();
      confirmationAttempts=check;
      transport = typeof rail.waitPublishTransport === 'function' ? await rail.waitPublishTransport() : { ok: true };
      const graphql = await gql.wait(check===1?2500:15000);
      publicationProof = await resolveCurrentPublication(page, titulo, graphql, transport);
      if(publicationProof||transport?.failed||transport?.hasErrors)break;
      // A settled unreadable-body promise resolves immediately. Space passive
      // rechecks even in that case, keeping the same observer and submit click.
      const recheckDelayMs=check<5?Math.max(0,15000-(Date.now()-checkStartedAt)):0;
      stepLog.appendJSONL(nome,'robe',{step:'publish_confirmation_retry',attempt:check,maxAttempts:5,recheckDelayMs,
        transportOk:transport?.transportOk===true,bodyPending:transport?.bodyPending===true});
      if(recheckDelayMs)await sleep(recheckDelayMs);
    }
    stepLog.appendJSONL(nome, 'robe', {
      step: rail.direct ? 'publish_direct_evidence' : 'publish_left_proxy',
      ok: !!publicationProof,
      transportSent:!!left.ok,
      confirmationAttempts,
      bytes: left.bytes || 0,
      transport,
      asn: proved.asn || null,
      ip: proved.ip || null
    });
    // Use observed creation or the naturally displayed result; no seller goto.
    if (publicationProof) {
      const retained=typeof rail.withStage==='function';
      if(!retained)try { await rail.destroy({ killFirst: true }); } catch {}
      gql.cleanup && gql.cleanup();
      return {
        ok: true,
        reason: rail.direct ? 'native_creation_confirmed' : 'sent_to_proxy',
        publishClicked: true,
        proxySent: !rail.direct,
        nativePublicationEvidence: true,
        confirmation: publicationProof.confirmation,
        robeClosed: !retained,
        bytes: left.bytes || 0,
        listingId: publicationProof.listingId,
        asn: proved.asn || null,
        ip: proved.ip || null
      };
    }
    try { if (rail.backToDirect) await rail.backToDirect(); } catch {}
    gql.cleanup && gql.cleanup();
    return { ok: false, reason: rail.direct?'publish_native_unconfirmed':'publish_not_left_proxy', publishClicked: true,
      publicationUncertain:true,confirmationAttempts,proxyRequired: !rail.direct, proxySent: false, stopAttempt:!!rail.direct, bytes: left.bytes || 0 };
  }
  if (rail && rail.backToDirect) {
    try { await rail.backToDirect(); } catch {}
  }
  const proxySent = !!(rail && proved && proved.ok === true && flowRes && flowRes.publishClicked);
  stepLog.appendJSONL(nome, 'robe', {
    step: 'exact_btn_flow_end',
    sequence: flowRes.sequence,
    publishClicked: flowRes.publishClicked,
    proxySent,
    asn: proved && proved.asn || null,
    ip: proved && proved.ip || null
  });
  if (rail && flowRes.publishClicked && proxySent !== true) {
    gql.cleanup && gql.cleanup();
    return { ok: false, reason: 'proxy_publish_blocked', proxyRequired: true, proxySent: false, publishClicked: false, attempts: proved && proved.attempts || 0 };
  }

  if (!flowRes.sequence.length) {
    await forensicScreenshot(page, nome, 'btn_flow_no_sequence');
    stepLog.appendJSONL(nome, 'robe', { step: 'publish_click_failed', reason: 'no_buttons_clicked' });
    gql.cleanup && gql.cleanup();
    return { ok: false, reason: 'publish_click_failed', publishClicked: false };
  }

  // The seller dashboard can still be visible underneath the dialog.
  // A sequence of advances alone never proves a submission. Do not replay.
  if (flowRes.publishClicked !== true) {
    gql.cleanup && gql.cleanup();
    return {ok:false, reason:'publish_click_unconfirmed', publishClicked:false, stopAttempt:true};
  }

  // Logging array para rounds de dwell (forense)
  const dwellDebugRounds = [];

  const dwellMs = PUBLISH_DWELL_MS;
  const t0 = Date.now();
  stepLog.appendJSONL('system', 'robe', { step: 'publish_click', at: t0 });

  // 4) Watcher de overlay dentro da dwell window (sentinela + deep + frames)
  const dwellEndsAt = Date.now() + dwellMs;
  let overlayHit = null;
  let roundNum = 0;

  while (Date.now() < dwellEndsAt && !overlayHit) {
    roundNum++;
    try {
      // Deep overlay scan — logs internos do browser.js pegam path/attrs/etc.
      overlayHit = await detectLimitOverlayEverywhere(page, 0);

      // Em cada ciclo, cole snapshot forense do DOM / dialogs / attrs
      const domSnapshot = await page.evaluate(() => {
        try {
          // Array of dialogs/roots in dom
          const dialogs = Array.from(document.querySelectorAll('[role="dialog"],[aria-modal="true"]')).map(el => ({
            id: el.id || null,
            class: el.className || null,
            ariaLabel: el.getAttribute('aria-label') || null,
            innerText: el.innerText ? el.innerText.slice(0,300) : null,
            outerHTML: el.outerHTML ? el.outerHTML.slice(0,300) : null,
          }));
          // Partial body snippet
          const bodyTxt = document.body && document.body.innerText ? document.body.innerText.slice(0,300) : '';
          // Also h2/h1
          const heads = Array.from(document.querySelectorAll('h1,h2')).map(h => (h.innerText || '').slice(0,100));
          return {dialogs, bodyTxt, heads};
        } catch (e) { return {dialogs:[], bodyTxt:'', heads:[]}; }
      }).catch(()=>({dialogs:[], bodyTxt:'', heads:[]}));

      // Log forense da rodada — chama só stepLog (não issues!)
      stepLog.appendJSONL(nome, 'robe', {
        step: 'dwell_debug_cycle',
        dwellRound: roundNum,
        overlayFound: overlayHit && overlayHit.blocked,
        overlayWhere: overlayHit && overlayHit.where,
        overlayTexts: overlayHit && overlayHit.joinedTexts,
        domSnapshot
      });

      if (overlayHit && overlayHit.blocked) break;
    } catch (e) {
      stepLog.appendJSONL(nome, 'robe', {step:'dwell_debug_exception', dwellRound: roundNum, err: e && e.message || e});
    }
    // Aguarda próximo ciclo (150ms)
    await sleep(150);
  }

  // Se overlay foi detectado em QUALQUER ponto da dwell, aborta instantaneamente
  if (overlayHit && overlayHit.blocked) {
    stepLog.appendJSONL('system', 'robe', { step: 'publish_fail_overlay_during_dwell', overlayWhere: overlayHit.where || '', ms: (Date.now() - t0) });
    gql.cleanup();
    return { ok: false, reason: 'limit_overlay', publishClicked: !!(flowRes && flowRes.publishClicked), overlay: { found: true, where: overlayHit.where || 'everywhere', h2: overlayHit.joinedTexts || '' } };
  }

  // 3. Aguarde até acabar o dwell (se overlay não encontrado)
  if (!overlayHit || !overlayHit.blocked) {
    await sleep(Math.max(0, dwellEndsAt - Date.now()));
  }

  // 5) Paralelamente, observe rota (sinal de “rumo ao painel”), mas sem aceitar sucesso ainda
  const routeHintP = waitForSellerRouteStable(page, { timeoutMs: PUBLISH_SUCCESS_ROUTE_MS })
    .then(ok => !!ok)
    .catch(() => false);

  // 7) Dwell de 8s concluído sem overlay — SÓ AGORA valide sucesso:
  // 7.1) DOM final/rota estável ou seller dashboard visível?
  let routeOk = false;
  try {
    routeOk = (await routeHintP) || (await isSellerListOrDashboard(page));
  } catch { routeOk = false; }

  // 7.2) Caso a rota/DOM não estejam estáveis, valide por evidência textual pós-dwell
  let evidenceOk = false;
  if (!routeOk) {
    evidenceOk = await waitPublishedEvidence(page, titulo, { maxMs: 2500 }).catch(() => false);
  }

  const graphql = await gql.wait(2500);
  const publicationProof = await resolveCurrentPublication(page, titulo, graphql, null);
  const graphqlConfirmed = !!publicationProof;
  if (publicationProof) {
    stepLog.appendJSONL('system', 'robe', {
      step: 'publish_success_after_dwell',
      trigger: graphqlConfirmed ? 'graphql' : routeOk ? 'route' : 'evidence_post_dwell',
      ms: (Date.now() - t0)
    });
    gql.cleanup();
    return { ok: true, publishClicked: true, reason: 'published_graphql', listingId: publicationProof.listingId, nativePublicationEvidence: true, confirmation: publicationProof.confirmation };
  }

  // 8) Nem rota, nem evidência pós-dwell — último check de overlay (curto) e falha/indefinido
  const lateOverlay = await detectLimitOverlayEverywhere(page, 1800);
  if (lateOverlay && lateOverlay.blocked) {
    stepLog.appendJSONL('system', 'robe', { step: 'publish_fail_late_overlay_after_dwell', overlayWhere: lateOverlay.where || '' });
    gql.cleanup();
    return { ok: false, reason: 'limit_overlay', publishClicked: !!(flowRes && flowRes.publishClicked), overlay: { found: true, where: lateOverlay.where || 'late', h2: lateOverlay.joinedTexts || '' } };
  }

  // Logging forense em “indeterminate”
  try {
    const snapshot = await page.evaluate(() => (window.top || window).___ROBE_LIMIT_OVERLAY__ || null).catch(()=>null);
    stepLog.appendJSONL(nome || 'system', 'robe', {
      step: 'publish_indeterminate_forensic',
      url: (page.url && page.url()) || '',
      sentinel: snapshot || null,
      ts: Date.now()
    });
    if (issues && typeof issues.append === 'function') {
      await issues.append(nome || 'system', 'mil_action', 'publish_indeterminate');
    }
  } catch {}

  // Adicione logging forense caso publish fique indeterminate (DOM dump + screenshot)
  try {
    const html = await page.content().catch(()=> '');
    stepLog.appendJSONL(nome || 'system', 'robe', {
      step: 'publish_indeterminate_dom_dump',
      url: (page.url && page.url()) || '',
      htmlSnippet: (html || '').slice(0, 50000)
    });
    try { await page.screenshot({ path: path.join(__dirname, '..', 'dados', 'perfis', nome, `publish_indeterminate_${Date.now()}.png`) }).catch(()=>{}); } catch {}
  } catch {}

  gql.cleanup();
  return { ok: false, reason: 'indeterminate', stopAttempt: true, publishClicked: !!(flowRes && flowRes.publishClicked) };
  } finally { gql.cleanup(); }
}

/**
 * Start Robe — rápido e robusto:
 * - Fast-lane readiness (3.5s) + fallback curto.
 * - Espera curta se restar <5s de cooldown; aborta sem mexer no cooldown se faltar mais.
 * - Cooldown padrão 25–50min após sucesso ou erro; nada no abort por cooldown. NUNCA penalidade/backoff especial.
 * - Pós-publicação: se detectar “painel/listagem” fecha imediatamente; senão fecha em até 3s (sem popup).
 *   Se houver popup, aceita e espera ~2.5s, depois fecha.
 * - Minimização suave apenas desta aba (após anti-detect).
 */
async function startRobe(browser, nome, robePauseMs = 0, workingNames = [], photoDeletePolicy = 'after_all_working_posted') {
  const config = serverConfig.readServerConfigEffective().robe;
  if (!batchPolicy.windowOpen(config)) {
    await require('./robeWindowCooldown').reschedule(nome,{config,store:manifestStore});
    return { ok: false, skipped: true, reason: 'posting_window_closed', published: false };
  }
  if (activeBatches.has(nome)) return { ok: false, skipped: true, reason: 'batch_already_active', published: false };
  const manifest = await manifestStore.read(nome);
  if (!manifest?.fp || !manifest?.cookies) return { ok: false, error: 'incomplete_manifest' };
  const quarantine = require('./robeRateLimit').until(manifest);
  if (quarantine) return { ok: false, skipped: true, reason: 'rate_limited', published: false, nextAt: quarantine };
  const hold = Math.max(Number(manifest.robeCooldownUntil) || 0, require('./marketplaceIdentityState').holdUntil(manifest));
  if (hold > Date.now() + 5000) return { ok: false, skipped: true, reason: 'cooldown', published: false };
  if (hold > Date.now()) await sleep(hold - Date.now() + 300);
  const rhythm = require('./robeRhythm');
  const admission = await rhythm.admit(nome,config,{store:manifestStore});
  if (activeBatches.has(nome)) return { ok: false, skipped: true, reason: 'batch_already_active', published: false };
  if (admission.action !== 'post') return { ok:false,skipped:true,reason:`rhythm_${admission.reason || admission.action}`,published:false,nextAt:admission.nextAt };
  const count = admission.count;
  const batchId = stepLog.attemptId();
  let rail = null, rhythmStarted = false, outcome = null;
  const context = { accountBrowser: browser, rail: null, routing: { cities: [] }, page: null, deadlineAt: Infinity };
  const emit = row => stepLog.appendJSONL(nome, 'robe', { batchId, ...row });
  if (activeBatches.has(nome)) return { ok: false, skipped: true, reason: 'batch_already_active', published: false };
  activeBatches.add(nome);
  try {
    if(!browser.__ctUnifiedDirect&&!browser.__ctVirtusProxy&&require('./accountDirectSession').enabled()){
      await require('./accountDirectSession').prepare(browser,nome,{onEvent:row=>emit(row)});
    }
    if (browser.__ctUnifiedDirect || require('./mobilePublishProxy').readSettings().enabled === true) {
      rail = await require('./robeRail').openRobeRail({ nome, liveBrowser: browser, purpose: 'publish', batchSize: count });
      context.rail = rail; browser = rail.browser;
    }
    if(!browser.__ctUnifiedDirect)require('./robeBatchSignal').begin(browser,nome);
    if (!batchPolicy.windowOpen(serverConfig.readServerConfigEffective().robe)) {
      await require('./robeWindowCooldown').reschedule(nome,{config:serverConfig.readServerConfigEffective().robe,store:manifestStore});
      return { ok: false, skipped: true, reason: 'posting_window_closed_after_admission', published: false };
    }
    const state = rail?.operationSnapshot?.();
    if (state && state.batchSize !== count) return { ok: false, skipped: true, reason: 'proxy_batch_admission_reconciled', published: false };
    const authorized = state?.absoluteDeadline ? state.absoluteDeadline * 1000 - 5000 : Infinity;
    context.deadlineAt = Math.min(Date.now() + batchPolicy.batchBudgetMs(count), authorized);
    const begun = await rhythm.begin(nome,admission.roundId,{store:manifestStore});
    if (begun.action !== 'started') return {ok:false,skipped:true,reason:'rhythm_round_changed',published:false};
    rhythmStarted = true;
    emit({ step: 'robe_batch_start', target: count, resumed:admission.resumed===true, completedBefore:admission.completedCount||0, baseCount:admission.baseCount, light:admission.light, roundId:admission.roundId, budgetMs: context.deadlineAt - Date.now(), proxy: !!rail });
    const shouldStopBatch=async () => {
        if (!browser.__ctUnifiedDirect && require('./robeBatchSignal').pending(browser)) return 'inbound_during_batch';
        if (!browser.isConnected?.()) return 'browser_disconnected';
        if (Date.now() >= context.deadlineAt) return 'batch_watchdog';
        const current = await manifestStore.read(nome);
        if (require('./robeRateLimit').until(current)) return 'rate_limited';
        const blocked = require('./accountSecurityGate').fromFlags(current?.accountFlags);
        if (blocked) return 'account_security:' + blocked;
        if (require('./marketplaceIdentityState').holdUntil(current || {}) > Date.now()) return 'identity_review_24h';
        if (rail?.operationSnapshot?.()?.healthy === false) return 'proxy_unhealthy';
        const store = require('./fileStore');
        const desired = store.readJsonSafe(store.desiredPath, { perfis: {} }).perfis?.[nome];
        if (desired?.humanHold || desired?.active === false) return 'profile_paused';
        return null;
      };
    const result = await batchPolicy.executeBatch({
      count, onEvent: emit,
      shouldStop:shouldStopBatch,
      between: async () => {
        if (context.page && !context.page.isClosed?.()) await require('./uiCadence').wait(context.page, jitter(2500,5000));
      },
      afterConfirmed: async ({completedCount,remaining}) => {
        await rhythm.checkpoint(nome,admission.roundId,(admission.completedCount||0)+completedCount,{store:manifestStore});
        if(browser.__ctUnifiedDirect)await browser.__ctUnifiedDirect.ui.checkpoint();
        if(!browser.__ctUnifiedDirect&&require('./robeBatchSignal').pending(browser))return remaining?'inbound_during_batch':null;
        if(!remaining)return null;
        const current=await manifestStore.read(nome);
        if(require('./robeRateLimit').until(current))return 'rate_limited';
        if(require('./marketplaceIdentityState').holdUntil(current||{})>Date.now())return 'identity_review_24h';
        if(require('./accountSecurityGate').fromFlags(current?.accountFlags))return 'account_security';
        return null;
      },
      publish: async ({ index, last }) => {
        const result=await require('./robeItemRetry').run({
          shouldStop:shouldStopBatch,onEvent:row=>emit({index:index+1,...row}),
          wait:async ms=>{
            if(browser.__ctUnifiedDirect)await browser.__ctUnifiedDirect.ui.checkpoint();
            if(context.page&&!context.page.isClosed?.())await require('./uiCadence').wait(context.page,ms);else await sleep(ms);
          },
          publish:async({attempt,maxAttempts})=>{
            rail?.beginPublication(index+1);
            return startRobeItem(browser,nome,robePauseMs,workingNames,photoDeletePolicy,{
              ...context,index,count,last,retryManaged:true,retryAttempt:attempt,retryMaxAttempts:maxAttempts,
              onPage:page=>{context.page=page;}
            });
          }
        });
        if(result?.published)try{await flowAlertFlags.clearRobePostError(nome);}catch{}
        if (result?.published && result.city) context.routing.cities.push(result.city);
        return result;
      }
    });
    emit({ step: 'robe_batch_done', target: count, publishedCount: result.publishedCount, partial: result.partial, reason: result.reason });
    result.inboundDuringBatch=!browser.__ctUnifiedDirect&&require('./robeBatchSignal').pending(browser);
    if(result.inboundDuringBatch){result.discardedCount=count-result.publishedCount;result.roundId=admission.roundId;}
    outcome = result;
    return result;
  } finally {
    try {
      if (rhythmStarted) {
        await rhythm.complete(nome,admission.roundId,serverConfig.readServerConfigEffective().robe,
          {publishedCount:outcome?.publishedCount ?? null,reason:outcome?.reason || 'interrupted'},{store:manifestStore});
      }
    } finally {
      try { if (rail) await rail.destroy(); else if (context.page && !context.page.isClosed?.()) await closeAccountWorkPage(context.accountBrowser, context.page); }
      finally { activeBatches.delete(nome); }
    }
  }
}

async function startRobeItem(browser, nome, robePauseMs = 0, workingNames = [], photoDeletePolicy = 'after_all_working_posted', batch = null) {
  let limitPostingHit = false;
  let rateLimitedHit = false;
  let page = null;
  let robeRailHandle = null;
  let accountBrowser = null;
  let postPublishSource = null;
  let published = false;
  let publicationUncertain=false;
  let sawBeforeUnloadDialog = false;
  let abortedByCooldown = false;
  let abortedByClose = false;
  let abortedByRuntimeRecovery = false;
  let cooldownApplied = false; // controla se o cooldown já foi aplicado no catch
  // login_required: preserva aba create p/ remediação.
  // MKT Desativado: FECHA aba create (economia) e sobe throw → humano na aba 0.
  let preserveCreatePageForHuman = false;
  let marketplaceDisabledAbort = false;
  let fotoNome = null;
  let fotoPath = null;
  let fotoUploaded = false;
  let postFlowStarted = false;
  let cidadePerfil = null; // ADEQUAÇÃO: tornar visível no catch
  let postingLocationScope = null;
  let cycleTimer, currentWorkPage;
  const workPages = new Set();

  // V2: cooldown preferencial vem do worker (sessão/lote) em robePauseMs.
  // Fallback legado permanece para segurança em caso de ausência do plano.
  const robePauseMsSafe = (() => {
    const n = Number(robePauseMs || 0);
    if (!Number.isFinite(n)) return 0;
    if (n < 15_000) return 0;
    if (n > (6 * 60 * 60 * 1000)) return 0;
    return Math.floor(n);
  })();

  // Cooldown padrão: após post/sessão, usa robePauseMsSafe; fallback 25–50min.
  const stepLogArr = [];

  const attId = stepLog.attemptId();
  const navigationTicket = Math.random() * 100;
  const navigationMode = navigationTicket < 45 ? 'pre_only' : navigationTicket < 65 ? 'direct_only' : navigationTicket < 85 ? 'post_only' : 'pre_and_post';
  const preNavigation = navigationMode === 'pre_only' || navigationMode === 'pre_and_post';
  const postNavigation = navigationMode === 'post_only' || navigationMode === 'pre_and_post';
  stepLog.appendJSONL(nome, 'robe', { attempt: attId, step: 'robe_navigation_mode', mode: navigationMode });
  stepLog.appendJSONL(nome, 'robe', { attempt: attId, step: 'start', robePauseMs });
  // #region agent log
  try { provisionAudit.append({ ts: Date.now(), event: 'dbg_robe_start_entry', nome: String(nome || ''), attId: String(attId || ''), robePauseMs: Number(robePauseMs || 0) }); } catch {}
  // #endregion

  logger.info(`[ROBE][startRobe] INÍCIO`, { nome, robePauseMs, horario: new Date().toLocaleString() });

  let perfilPath, manifest;
  let postPublishIdResult = null;
  let confirmedListingId = null;
  let dialogHandler = null;
  let photoCommitted = false;

  try {
    // Leitura do manifest via manifestStore (com retry e tolerância)
    manifest = await manifestStore.read(nome);

    // Limpa pauseReason residual antes do novo ciclo (SÓ se cooldown zerou e NÃO for 'limit_posting')
    try {
      await manifestStore.update(nome, m => {
        m = m || {};
        const now = Date.now();
        const left = Math.max(0, (m.robeCooldownUntil||0) - now);
        if (left <= 0 && m.robePauseReason && m.robePauseReason !== 'limit_posting') {
          delete m.robePauseReason;
        }
        return m;
      });
    } catch {}

    // ATENÇÃO: Não congele o perfil por “manifesto ausente” transitório.
    if (!manifest) {
      try { await logIssue(nome, 'robe_error', 'manifest ausente; retorno ao worker (sem freeze local)'); } catch {}
      return { ok: false, error: 'no_manifest' };
    }
    if (!manifest.cookies || !manifest.fp) {
      try { await logIssue(nome, 'robe_error', 'manifest incompleto (cookies/fp); retorno ao worker (sem freeze local)'); } catch {}
      return { ok: false, error: 'incomplete_manifest' };
    }

    // Cooldown: espera curto se faltar pouco; aborta sem mexer no cooldown se faltar muito
    const now = Date.now();
    const leftMs = Math.max(manifest.robeCooldownUntil||0,require('./marketplaceIdentityState').holdUntil(manifest,now)) - now;
    if (!batch && leftMs > 0) {
      if (leftMs <= 5000) {
        await sleep(leftMs + 300);
      } else {
        const ate = new Date(manifest.robeCooldownUntil).toLocaleString();
        stepLogArr.push(`[${nome}] Cooldown ainda ativo por ${Math.ceil(leftMs/1000)}s (até ${ate}). Abortando sem atualizar pause.`);
        abortedByCooldown = true;
        logger.warn(`[ROBE] Cooldown ativo; abortando`, { nome, leftMs, until: ate });
        // NÃO criar mensagens para “abortedByCooldown”
        return { ok: false, error: `cooldown_until_${ate}`, log: stepLogArr };
      }
    }

    if (batch) {
      accountBrowser = batch.accountBrowser;
      robeRailHandle = batch.rail;
    } else if (require('./mobilePublishProxy').readSettings().enabled === true) {
      try {
        accountBrowser = browser;
        robeRailHandle = await require('./robeRail').openRobeRail({
          nome,
          cookies: manifest.cookies,
          liveBrowser: accountBrowser
        });
        browser = robeRailHandle.browser;
      } catch (e) {
        if(e?.message==='proxy_runtime_recovery_priority')throw e;
        const err = new Error('proxy_mobile_unavailable');
        err.PROXY_PUBLISH = true;
        throw err;
      }
    }

    // Nova aba + patchPage (sem minimizar/off-screen)
    const coords = resolvePatchCoordsForProfile(nome, manifest || {});
    // Pré-seleciona foto antes de abrir/create para reduzir janela de degradação entre recovery e upload.
    // V3/V4/V5: consome slot {city,size,...} ANTES da foto (pasta Desktop/fotos/{p,m,g}).
    let robeWorkModeEarly = 'v1';
    try {
      const cfgEarly = serverConfig.readServerConfigEffective();
      robeWorkModeEarly = String(cfgEarly && cfgEarly.robe && cfgEarly.robe.workMode || 'v1').trim().toLowerCase();
    } catch {}
    let postingSize = null;
    if (robeWorkModeEarly === 'v3_pmg' || robeWorkModeEarly === 'v4_bairros' || robeWorkModeEarly === 'v5_accounts') {
      try {
        const slot = await pickPostingSlotForRunV2(nome, { batch: batch?.routing });
        cidadePerfil = slot && slot.city ? String(slot.city) : null;
        postingSize = slot && slot.size ? String(slot.size).toUpperCase() : null;
        postingLocationScope = slot && slot.scope ? {
          scope: String(slot.scope || '').trim().toLowerCase() || null,
          neighborhoodId: String(slot.neighborhoodId || '').trim() || null,
          neighborhoodName: String(slot.neighborhoodName || '').trim() || null,
          locationPool: Array.isArray(slot.locationPool) ? slot.locationPool.slice() : null
        } : null;
        if (!cidadePerfil || !postingSize) {
          throw new Error(robeWorkModeEarly === 'v5_accounts' ? 'robe_v5_slot_unavailable' : robeWorkModeEarly === 'v4_bairros' ? 'robe_v4_slot_unavailable' : 'robe_v3_slot_unavailable');
        }
        stepLog.appendJSONL(nome, 'robe', {
          attempt: attId,
          step: robeWorkModeEarly === 'v5_accounts' ? 'posting_slot_selected_v5' : robeWorkModeEarly === 'v4_bairros' ? 'posting_slot_selected_v4' : 'posting_slot_selected_v3',
          assignmentRevision: slot?.v5AssignmentRevision ?? null,
          city: cidadePerfil,
          size: postingSize,
          scope: postingLocationScope ? postingLocationScope.scope : null,
          neighborhoodId: postingLocationScope ? postingLocationScope.neighborhoodId : null,
          neighborhoodName: postingLocationScope ? postingLocationScope.neighborhoodName : null
        });
      } catch (e) {
        const msg = (e && e.message) ? String(e.message) : String(e);
        stepLog.appendJSONL(nome, 'robe', { attempt: attId, step: 'posting_slot_pick_failed', error: msg });
        throw new Error(`${robeWorkModeEarly === 'v5_accounts' ? 'robe_v5_city_unavailable' : robeWorkModeEarly === 'v4_bairros' ? 'robe_v4_city_unavailable' : 'robe_v3_city_unavailable'}:${msg}`);
      }
    }
    const photoPickStartedAt = Date.now();
    let pick = await fotos.pickPhotoForAccount(nome, workingNames, postingSize ? { size: postingSize } : undefined);
    // Auto-heal: se a conta entrou em "sem foto" apesar do pool existir, limpar histórico dela no índice e tentar 1x.
    // Isso evita travar operação por inconsistência do registry (ex.: consumo indevido por falhas antigas).
    if (!pick.ok && pick.error === 'no-photo-available') {
      try {
        const heal = await fotos.clearAccountHistory(nome).catch(() => null);
        try {
          provisionAudit.append({
            ts: Date.now(),
            event: 'dbg_robe_no_photo_auto_heal',
            nome: String(nome || ''),
            attId: String(attId || ''),
            heal
          });
        } catch {}
      } catch {}
      pick = await fotos.pickPhotoForAccount(nome, workingNames, postingSize ? { size: postingSize } : undefined);
    }
    if (!pick.ok) {
      const reason = pick.error || 'no-photo-available';
      throw new Error(`Sem foto disponível para esta conta (${reason}).`);
    }
    fotoPath = pick.absPath;
    fotoNome = pick.file;
    // #region agent log
    try {
      provisionAudit.append({
        ts: Date.now(),
        event: 'dbg_robe_photo_prepicked',
        nome: String(nome || ''),
        attId: String(attId || ''),
        file: String(fotoNome || ''),
        requestedSize: postingSize || null,
        usedScope: pick.usedScope || null,
        fallback: !!pick.fallback,
        durMs: Number(Date.now() - photoPickStartedAt)
      });
    } catch {}
    // #endregion
    if (postingSize && pick.fallback) {
      try {
        stepLog.appendJSONL(nome, 'robe', {
          attempt: attId,
          step: 'photo_fallback_used',
          requestedSize: postingSize,
          usedScope: pick.usedScope || null,
          file: fotoNome
        });
      } catch {}
    }

    postFlowStarted = true;
    const routeEvidence = { preNavigation, batchContinue: !!batch?.index };
    const cycleDeadline = Math.min(Date.now() + BUDGET_TOTAL_MS, batch?.deadlineAt || Infinity);
    const interactionBudget = require('./interactionBudget');
    routeEvidence.cycleDeadline = cycleDeadline;
    routeEvidence.watchWorkPage = work => {
      interactionBudget.setPageDeadline(work, cycleDeadline);
      workPages.add(work);
      currentWorkPage = work;
      if (batch) { batch.page = work; batch.onPage?.(work); }
    };
    cycleTimer = setTimeout(() => {
      try { stepLog.appendJSONL(nome, 'robe', { attempt: attId, step: 'robe_cycle_watchdog', published }); } catch {}
      if (currentWorkPage && !currentWorkPage.isClosed?.() && !isPrimaryWorkPage(currentWorkPage)) {
        safeClosePage(currentWorkPage, { nome, reason: 'robe_cycle_watchdog' }).catch(() => {});
      }
    }, BUDGET_TOTAL_MS);
    cycleTimer.unref?.();
    page = await openCreateItemPageRobust(browser, nome, coords, attId, routeEvidence);
    // Native requests/cache: do not replace composer GraphQL responses with stubs.
    installCreatePageForensics(page, nome, attId);
    stepLogArr.push(`[${nome}] Aba de trabalho pronta para o Robe`);

    // PASSO 1 — Detector ultra-específico antes de qualquer attach/fastDetect/overlay:
    // GUARDA ULTRA-RÁPIDO: Detecta <span>Limite atingido</span> e ABORTA na hora
    // Aguarda DOM básico sem fragilidade, com fallback
    const waitBody = async () => {
      const result=await require('./composerReadiness').waitBody(page,{timeoutMs:120000});
      stepLog.appendJSONL(nome,'robe',{attempt:attId,step:'create_body_readiness',...result});
      return result.ok===true;
    };
    const hasBody = await waitBody();
    if (!hasBody) throw new Error('create_body_not_available');

    // MKT Desativado (após body) — permanente, não confundir com "Limite atingido"
    // Fecha aba 1 create → throw → worker invoca humano na aba 0.
    try {
      const md = await detectMarketplaceDisabled(page).catch(() => ({ disabled: false }));
      if (md && md.disabled === true) {
        logger.warn('[ROBE] Marketplace desativado detectado — fecha create + humano aba0', { nome, attId });
        try { await safeClosePage(page); } catch {}
        page = null;
        throw makeRobeMarketplaceDisabledError(md);
      }
    } catch (e) {
      if (e && e.ROBE_MARKETPLACE_DISABLED === true) throw e;
    }

    const bloqueioLimite = await page.evaluate(() => {
      function normalize(str) {
        return (str || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
      }
      return Array.from(document.querySelectorAll('span')).some(span =>
        normalize(span.innerText || span.textContent) === 'limite atingido' &&
        window.getComputedStyle(span).visibility !== 'hidden' &&
        window.getComputedStyle(span).display !== 'none'
      );
    });
    if (bloqueioLimite) {
      logger.warn('[ROBE] Limite atingido detectado — pausando 24h', { nome, attId });
      await applyLimitPostingAndAbort({ page, nome, attId, where: 'span_limite_atingido' });
      return;
    }

    await attachLimitOverlaySentinel(page).catch(() => {}); // Sentinela leve armada

    /* --- PATCH INICIO (DESATIVADO PELO NOVO DETECTOR ULTRA-ESPECÍFICO) ---
    // Checagem precoce de bloqueio de limite de postagem (fast-probe leve; sem penalizar hot path)
    const earlyPreNavProbe = await fastDetectPostingLimit(page, { timeoutMs: 40 });
    if (earlyPreNavProbe && earlyPreNavProbe.found) {
      logger.warn('[ROBE] Limite de postagem DETECTADO (pre-nav) — abortando Robe e aplicando pausa 24h', { nome, attId });
      await applyLimitPostingAndAbort({ page, nome, attId, where: 'early_detect_pre_nav_fast_probe', overlaySnapshot: earlyPreNavProbe });
      return; // Saída antecipada, não tenta publicar nem executar etapas seguintes!
    }
    --- PATCH FIM --- */

    // Captura possíveis diálogos
    dialogHandler = async dlg => {
      try {
        const t = dlg.type && dlg.type();
        const m = (dlg.message && dlg.message()) || '';
        if (t === 'beforeunload' || /sair|deixar|leave this page|continuar/i.test(m)) {
          sawBeforeUnloadDialog = true;
          await dlg.accept().catch(()=>{});
        } else {
          await dlg.dismiss().catch(()=>{});
        }
      } catch {}
    };
    page.on('dialog', dialogHandler);

    // Interceptação de recursos — NUNCA bloquear assets nem usar setRequestInterception
    // Marketplace create/posting: NÃO bloquear NENHUM asset. Mantém patchPage limpo.

    await require('./accountSecurityGate').assertAllowed(page,nome);
    await require('./workAuthentication').assertAuthenticated(page,nome);
    // Fast-lane readiness (3.5s). Se não ficar pronto, fallback com seletor (8s).
    const readyFast = await waitForCreateItemReady(page, { timeout: 3500 });
    if (!readyFast) {
      await page.waitForSelector('input[type="file"][accept*="image"], input[type="file"]', {
        timeout: 8000
      }).catch(() => {});
    }
    await captureCreatePageVitals(page, nome, attId, `after_ready_fastlane_${readyFast ? 'ok' : 'fallback'}`);
    let vitals = await readCreatePageVitals(page);
    if (isCreateFormDegraded(vitals)) {
      // #region agent log
      try { provisionAudit.append({ ts: Date.now(), event: 'dbg_create_page_degraded_detected', nome: String(nome || ''), attId: String(attId || ''), vitals }); } catch {}
      // #endregion
      for (let recoverAttempt = 1; recoverAttempt <= 2; recoverAttempt++) {
        const rl = page && page.__ctMarketplaceComposerRateLimited ? page.__ctMarketplaceComposerRateLimited : null;
        if (rl && Number(rl.ts || 0) > 0) {
          // #region agent log
          try { provisionAudit.append({ ts: Date.now(), event: 'dbg_create_page_recover_skipped_rate_limit', nome: String(nome || ''), attId: String(attId || ''), recoverAttempt: Number(recoverAttempt || 0), rateLimit: rl }); } catch {}
          // #endregion
          break;
        }
        try {
          routeEvidence.recovery = true;
          await connectLane.withHeavyNav({ kind: 'robe_recover_create_goto', nome }, async () => {
            await page.goto('https://www.facebook.com/marketplace/create/item', { waitUntil: 'domcontentloaded', timeout: 45000 });
          });
        } catch {}
        await waitForCreateItemReady(page, { timeout: 5000 }).catch(()=>false);
        await page.waitForSelector('input[type="file"][accept*="image"], input[type="file"]', { timeout: 5000 }).catch(()=>{});
        await captureCreatePageVitals(page, nome, attId, `recover_create_form_attempt_${recoverAttempt}`);
        vitals = await readCreatePageVitals(page);
        if (!isCreateFormDegraded(vitals)) break;
      }
      const rlAfter = page && page.__ctMarketplaceComposerRateLimited ? page.__ctMarketplaceComposerRateLimited : null;
      if (isCreateFormDegraded(vitals) && rlAfter && Number(rlAfter.ts || 0) > 0) {
        throw new Error(`${MARKETPLACE_RATE_LIMIT_ERR}: ${String((rlAfter && rlAfter.message) || '').slice(0, 200)}`);
      }
    }
    // A timeout is not permission to interact with an unfinished composer.
    // Keep the existing proxy turn while waiting; do not reload a healthy page.
    let createReady = await waitForCreateItemReady(page, { timeout: 120000 });
    if (createReady && !routeEvidence.recovery && await require('./robeComposeReady').normalizeBlankOverlay(
      page, routeEvidence.route, task => connectLane.withHeavyNav({kind:'robe_recover_create_goto',nome},task)
    )) {
      routeEvidence.recovery = true;
      stepLog.appendJSONL(nome, 'robe', {attempt:attId,step:'compose_overlay_recovery',reason:'empty_dialog_over_background'});
      if (!await waitBody()) throw Error('create_body_not_available');
      await require('./accountSecurityGate').assertAllowed(page,nome);
      await require('./workAuthentication').assertAuthenticated(page,nome);
      const market = await detectMarketplaceDisabled(page);
      if (market?.disabled === true) throw makeRobeMarketplaceDisabledError(market);
      await attachLimitOverlaySentinel(page);
      createReady = await waitForCreateItemReady(page,{timeout:120000});
    }
    stepLog.appendJSONL(nome, 'robe', { attempt: attId, step: 'create_form_readiness', ok: createReady });
    stepLog.appendJSONL(nome, 'robe', { attempt: attId, ...robeNavigationFlow.formEvidence(routeEvidence.route, createReady, routeEvidence.recovery) });
    if (!createReady) throw new Error('create_form_not_ready');
    stepLog.appendJSONL(nome, 'robe', { attempt: attId, step: 'create_ready_fastlane', ok: readyFast });

    // Micro settle (2 frames + 100–220 ms); substituído por sleep apenas (alteração)
    await require('./uiCadence').pause(page, 100, 220);
    stepLogArr.push(`[${nome}] Tela de criar item pronta (fast-lane)`);

    // PASSO 2 — Segunda checagem (racing severo) logo após readiness:
    const bloqueioLimite2 = await page.evaluate(() => {
      function normalize(str) {
        return (str || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
      }
      return Array.from(document.querySelectorAll('span')).some(span =>
        normalize(span.innerText || span.textContent) === 'limite atingido' &&
        window.getComputedStyle(span).visibility !== 'hidden' &&
        window.getComputedStyle(span).display !== 'none'
      );
    });
    if (bloqueioLimite2) {
      logger.warn('[ROBE] Limite atingido detectado (ready) — pausando 24h', { nome, attId });
      await applyLimitPostingAndAbort({ page, nome, attId, where: 'span_limite_atingido_ready' });
      return;
    }

    /* FAST-PROBE após readiness (DESATIVADO PELO NOVO DETECTOR)
    const readyProbe = await fastDetectPostingLimit(page, { timeoutMs: 1000 });
    if (readyProbe && readyProbe.found) {
      stepLog.appendJSONL(nome, 'robe', { attempt: attId, step: 'limit_detect_fast_ready', where: 'after_ready', h2: String(readyProbe.h2||'').slice(0,200) });
      await applyLimitPostingAndAbort({ page, nome, attId, where: 'after_ready_fast_probe', overlaySnapshot: readyProbe });
      return;
    }
    */

    // Watcher background (opcional) — sem await — protege contra overlays AJAX/racing durante o preenchimento
    (async () => {
      const late = await waitSentinelLimitOverlay(page, 45000);
      if (late && late.found) {
        try {
          await applyLimitPostingAndAbort({ page, nome, attId, where: 'background_watch', overlaySnapshot: late });
        } catch {}
      }
    })().catch(()=>{});

    const composePlan = createComposeTimingPlan();
    if (composePlan && composePlan.enabled) {
      try {
        stepLog.appendJSONL(nome, 'robe', {
          attempt: attId,
          step: 'humanize_compose_plan',
          totalTargetMs: composePlan.totalTargetMs,
          phaseSlotsMs: composePlan.slots
        });
      } catch {}
      markComposeStart(composePlan);
    }

    const photoSize = /^[pmg]$/i.test(pick.usedScope) ? pick.usedScope : null;
    const titulo = pickRandomItemTitulo(photoSize, selection => stepLog.appendJSONL(nome, 'robe', { attempt: attId, step: 'item_title_photo_pack', photoScope: photoSize, ...selection }));
    const completedFields = new Set();
    let selectedCategory = null, selectedCondition = null, selectedDescription = null;
    const composeActions = {
      photos: async () => {
        // Upload - procurar no documento, shadow DOM e frames; se necessário, acionar seletor de fotos.
        // Se a tela degradar nesse ponto (após fastlane), recarrega create/item 1x para retentativa real.
        let inputFoto = null;
        for (let uploadAttempt = 1; uploadAttempt <= 3 && !inputFoto; uploadAttempt++) {
          inputFoto = await findFileInputEverywhere(page);
          if (inputFoto) break;
          await captureCreatePageVitals(page, nome, attId, 'before_trigger_photo_picker');
          await triggerPhotoPickerEverywhere(page);
          await page.waitForFunction(() => {
            const pick = (root) => {
              if (!root) return false;
              const direct = root.querySelector && root.querySelector('input[type="file"][accept*="image"], input[type="file"]');
              if (direct) return true;
              const queue = [];
              if (root.children && root.children.length) {
                for (const el of root.children) queue.push(el);
              } else if (root.documentElement) {
                queue.push(root.documentElement);
              }
              while (queue.length) {
                const el = queue.shift();
                if (!el) continue;
                if (el.tagName === 'INPUT' && String(el.type || '').toLowerCase() === 'file') return true;
                if (el.shadowRoot && pick(el.shadowRoot)) return true;
                if (el.children && el.children.length) {
                  for (const c of el.children) queue.push(c);
                }
              }
              return false;
            };
            return pick(document);
          }, { timeout: 8000 }).catch(()=>{});
          inputFoto = await findFileInputEverywhere(page);
          if (inputFoto) break;

          await captureCreatePageVitals(page, nome, attId, `upload_input_not_found_attempt_${uploadAttempt}`);
          const uploadVitals = await readCreatePageVitals(page);
          const degradedAtUpload = isCreateFormDegraded(uploadVitals);
          // #region agent log
          try { provisionAudit.append({ ts: Date.now(), event: 'dbg_robe_upload_recover_probe', nome: String(nome || ''), attId: String(attId || ''), uploadAttempt: Number(uploadAttempt || 0), degradedAtUpload: !!degradedAtUpload, textLen: Number((uploadVitals && uploadVitals.textLen) || 0), fileInputs: Number((uploadVitals && uploadVitals.fileInputs) || 0) }); } catch {}
          // #endregion

          const rl = page && page.__ctMarketplaceComposerRateLimited ? page.__ctMarketplaceComposerRateLimited : null;
          if (!degradedAtUpload || uploadAttempt >= 3 || (rl && Number(rl.ts || 0) > 0)) break;

          if (completedFields.size) throw new Error('create_form_degraded_after_fields');
          try {
            await connectLane.withHeavyNav({ kind: 'robe_upload_recover_create_goto', nome }, async () => {
              await page.goto('https://www.facebook.com/marketplace/create/item', { waitUntil: 'domcontentloaded', timeout: 45000 });
            });
          } catch {}
          await waitForCreateItemReady(page, { timeout: 7000 }).catch(()=>false);
          await page.waitForSelector('input[type="file"][accept*="image"], input[type="file"]', { timeout: 6000 }).catch(()=>{});
          await captureCreatePageVitals(page, nome, attId, `upload_recover_create_attempt_${uploadAttempt}`);
        }
        if (!inputFoto) {
          await require('./accountSecurityGate').assertAllowed(page,nome);
        await require('./workAuthentication').assertAuthenticated(page,nome);
          await captureCreatePageVitals(page, nome, attId, 'upload_input_not_found_final');
          // #region agent log
          try { provisionAudit.append({ ts: Date.now(), event: 'dbg_robe_upload_input_not_found_after_trigger', nome: String(nome || ''), attId: String(attId || ''), url: (typeof page.url === 'function') ? String(page.url() || '') : '' }); } catch {}
          // #endregion
          // Antes de falhar, última checagem de bloqueio
          const late = await detectLimitOverlayEverywhere(page, 1500).catch(()=>null);
          if (late && late.blocked) {
            await applyLimitPostingAndAbort({ page, nome, attId, where: 'no_file_input_overlay', overlaySnapshot: late });
            return; // aborta por limit_posting como deve
          }
          // Última checagem semântica: ausência de input também pode ser "login_required" no fluxo do Robe.
          try {
            const lrNow = await detectLoginRequired(page).catch(() => ({ loginRequired: false }));
            if (lrNow && lrNow.loginRequired === true) {
              const rr = String((lrNow && lrNow.reason) || '').toLowerCase();
              if (rr === 'probe_failed' || rr.startsWith('probe_failed')) {
                try {
                  provisionAudit.append({
                    ts: Date.now(),
                    event: 'dbg_robe_upload_probe_failed_retry',
                    nome: String(nome || ''),
                    attId: String(attId || ''),
                    reason: String(lrNow.reason || ''),
                    source: String(lrNow.domain || ''),
                    url: (typeof page.url === 'function') ? String(page.url() || '') : ''
                  });
                } catch {}
                throw makeRobeProbeFailedError('upload_input_probe_failed');
              }
              try {
                provisionAudit.append({
                  ts: Date.now(),
                  event: 'dbg_robe_upload_login_required_detected',
                  nome: String(nome || ''),
                  attId: String(attId || ''),
                  reason: String(lrNow.reason || ''),
                  source: String(lrNow.domain || ''),
                  url: (typeof page.url === 'function') ? String(page.url() || '') : ''
                });
              } catch {}
              throw makeRobeLoginRequiredError(lrNow);
            }
          } catch (e) {
            if (e && (e.ROBE_LOGIN_REQUIRED === true || e.ROBE_PROBE_FAILED === true)) throw e;
          }
          throw new Error('Campo para upload de foto não localizado (frames varridos).');
        }
        await waitBeforeComposeAction(composePlan, 'before_upload', { nome, attId, page });
        const photoResult = await require('./robePhotoProcessor').withPreparedPhoto(fotoPath, async prepared => {
          const photoUpload = require('./photoUpload').watchPhotoUpload(page);
          stepLog.appendJSONL(nome, 'robe', { attempt: attId, step: 'upload_start', file: fotoNome, processed: true });
          try {
            try {
              const target = await inputFoto.evaluate(el => ({accept:el.accept || '',multiple:el.multiple,disabled:el.disabled,connected:el.isConnected}));
              stepLog.appendJSONL(nome, 'robe', {attempt:attId,step:'photo_input_selected',...target});
            } catch (error) { stepLog.appendJSONL(nome, 'robe', {attempt:attId,step:'photo_input_diagnostic_unavailable',error:String(error.message || error).slice(0,160)}); }
            await inputFoto.uploadFile(prepared.absPath);
            return await photoUpload.wait();
          } finally { photoUpload.cancel(); }
        }, { onEvent: ({ event, ...details }) => stepLog.appendJSONL(nome, 'robe', {
          attempt: attId, step: event, file: fotoNome, ...details
        }) });
        stepLog.appendJSONL(nome, 'robe', { attempt: attId, step: 'photo_upload_result', ...photoResult });
        if (!photoResult?.ok) throw new Error('photo_upload_unconfirmed:' + String(photoResult?.reason || 'unknown'));
        fotoUploaded = true;
        await require('./uiCadence').pause(page, 250, 450);
        completedFields.add('photos');
      },
      title: async () => {
        // TÍTULO
        await waitBeforeComposeAction(composePlan, 'before_title', { nome, attId, page });
        await preencherTitulo(page, titulo);
        stepLog.appendJSONL(nome, 'robe', { attempt: attId, step: 'title_ok', value: titulo });
        await require('./uiCadence').pause(page, 120, 220);
        completedFields.add('title');
      },
      price: async () => {
        // PREÇO
        await waitBeforeComposeAction(composePlan, 'before_price', { nome, attId, page });
        const price = batchPolicy.drawPrice(serverConfig.readServerConfigEffective().robe);
        await preencherPreco(page, price);
        stepLog.appendJSONL(nome, 'robe', { attempt: attId, step: 'price_ok', value: price });
        completedFields.add('price');
      },
      category: async () => {
        if (completedFields.has('category')) {
          stepLog.appendJSONL(nome, 'robe', { attempt: attId, step: 'compose_field_already_completed', field: 'category', reason: 'description_dependency' });
          return;
        }
        // CATEGORIA
        await waitBeforeComposeAction(composePlan, 'before_category', { nome, attId, page });
        const cat = selectedCategory = await selecionarCategoriaMoveis(page);
        stepLog.appendJSONL(nome, 'robe', {
          attempt: attId,
          step: 'category_ok',
          value: (cat && cat.value) ? cat.value : 'unknown',
          method: (cat && cat.method) ? cat.method : 'unknown'
        });
        completedFields.add('category');
      },
      condition: async () => {
        // CONDIÇÃO
        await waitBeforeComposeAction(composePlan, 'before_condition', { nome, attId, page });
        const cond = selectedCondition = await selecionarCondicaoNovo(page);
        stepLog.appendJSONL(nome, 'robe', {
          attempt: attId,
          step: 'condition_ok',
          value: (cond && cond.value) ? cond.value : 'unknown',
          method: (cond && cond.method) ? cond.method : 'unknown'
        });
        completedFields.add('condition');
      },
      description: async () => {
        if (serverConfig.readServerConfigEffective().robe.useItemDescriptionInAds === false) {
          stepLog.appendJSONL(nome, 'robe', { attempt: attId, step: 'description_skipped', reason: 'configuration_disabled' });
          return;
        }
        await waitBeforeComposeAction(composePlan, 'before_description', { nome, attId, page,
          prepareCategory: async () => {
            if (completedFields.has('category')) return false;
            stepLog.appendJSONL(nome, 'robe', { attempt: attId, step: 'compose_field_dependency', field: 'description', prerequisite: 'category' });
            await composeActions.category();
            return true;
          }
        });
        const descRes = await preencherDescricaoItem(page);
        if (!descRes || descRes.ok !== true) {
          throw new Error(`descricao_item_falhou:${String((descRes && descRes.reason) || 'unknown')}`);
        }
        selectedDescription = descRes.value;
        stepLog.appendJSONL(nome, 'robe', {
          attempt: attId,
          step: 'description_ok',
          len: Number(descRes.len || 0) || null,
          catalog: descRes.catalog
        });
        completedFields.add('description');
      }
    };
    await robeNavigationFlow.fillFields(composeActions, { onEvent: row => stepLog.appendJSONL(nome, 'robe', { attempt: attId, ...row }) });
    // A category render can reset condition. Repair only observed lost values,
    // after the shuffled fields and before Location/Next/Publish.
    if (!await _assertCategoriaApplied(page, selectedCategory.value)) {
      selectedCategory = await selecionarCategoriaMoveis(page);
      stepLog.appendJSONL(nome, 'robe', { attempt: attId, step: 'category_revalidated' });
    }
    if (!await require('./robeCategory').conditionApplied(page, selectedCondition.value)) {
      selectedCondition = await selecionarCondicaoNovo(page);
      stepLog.appendJSONL(nome, 'robe', { attempt: attId, step: 'condition_revalidated' });
    }
    // A later category render may clear/collapse optional fields. Reuse the
    // same description and only type again when its actual value was lost.
    if (typeof selectedDescription === 'string' && selectedDescription) {
      const verifiedDescription = await preencherDescricaoItem(page, selectedDescription);
      if (verifiedDescription?.ok !== true) throw Error('descricao_item_revalidation_failed');
      stepLog.appendJSONL(nome, 'robe', { attempt: attId, step: 'description_revalidated',
        repaired: verifiedDescription.typed === true, len: verifiedDescription.len });
    }

    // LOCALIZAÇÃO
    let robeWorkMode = 'v1';
    try {
      const cfgNow = serverConfig.readServerConfigEffective();
      robeWorkMode = String(cfgNow && cfgNow.robe && cfgNow.robe.workMode || 'v1').trim().toLowerCase();
    } catch {}
    let cityPickErr = null;
    // V3/V4 já consumiram o slot no início (antes da foto) — não puxar de novo da fila.
    if ((robeWorkMode !== 'v3_pmg' && robeWorkMode !== 'v4_bairros' && robeWorkMode !== 'v5_accounts') || !cidadePerfil) {
      try {
        cidadePerfil = await pickPostingCityForRun(nome);
      } catch (e) {
        cityPickErr = (e && e.message) ? String(e.message) : String(e);
        stepLog.appendJSONL(nome, 'robe', {
          attempt: attId,
          step: 'posting_city_pick_failed',
          error: cityPickErr
        });
      }
    }
    if (!cidadePerfil && (robeWorkMode === 'v2_auto' || robeWorkMode === 'v3_pmg' || robeWorkMode === 'v4_bairros' || robeWorkMode === 'v5_accounts')) {
      throw new Error(
        `${
          robeWorkMode === 'v4_bairros'
            ? 'robe_v4_city_unavailable'
            : (robeWorkMode === 'v3_pmg' ? 'robe_v3_city_unavailable' : 'robe_v2_city_unavailable')
        }${cityPickErr ? `:${cityPickErr}` : ''}`
      );
    }
    if (!cidadePerfil) {
      const fallbackCity = String(manifest.cidade || manifest.localizacao || manifest['localização'] || '').trim();
      let known = false;
      try { known = require('./countryGeo.js').isKnownCity(fallbackCity) === true; } catch {}
      if (!known) throw new Error('pais_sem_cidade_de_postagem');
      cidadePerfil = fallbackCity;
    } else {
      let knownPick = false;
      try { knownPick = require('./countryGeo.js').isKnownCity(cidadePerfil) === true; } catch {}
      if (!knownPick) throw new Error('cidade_fora_do_pais');
    }
    stepLog.appendJSONL(nome, 'robe', {
      attempt: attId,
      step: 'posting_city_selected',
      value: cidadePerfil,
      size: postingSize || null,
      scope: postingLocationScope ? postingLocationScope.scope : null,
      neighborhoodId: postingLocationScope ? postingLocationScope.neighborhoodId : null,
      neighborhoodName: postingLocationScope ? postingLocationScope.neighborhoodName : null
    });
    await waitBeforeComposeAction(composePlan, 'before_location', { nome, attId, page });
    const selectedLocation = await preencherLocalizacao(page, cidadePerfil, postingLocationScope, { nome, attId });
    const localUsada = selectedLocation.location;
    stepLog.appendJSONL(nome, 'robe', { attempt: attId, step: 'location_ok', query: localUsada, value: selectedLocation.value, source: selectedLocation.source, method: selectedLocation.method });
    await waitBeforeComposeAction(composePlan, 'before_publish', { nome, attId, page });

    // —————— ALTERAÇÃO APLICADA: Rotina publicarEFechar5s no lugar do pós-publicação anterior ——————

    // SUBSTITUIÇÃO MILITAR: PUBLICAÇÃO × OVERLAY-BLOCK (RACE)
    published = false; let pubRes;
    for (let i = 0; i < 2 && !published; i++) {
      stepLog.appendJSONL(nome, 'robe', { attempt: attId, step: 'publish_try_race', try: i+1 });
      pubRes = await publishAndWatch(page, titulo, nome, { watchOverlayMs: 12000 });
      publicationUncertain=pubRes?.publishClicked===true&&!pubRes?.ok;
      if (pubRes?.ok && pubRes.listingId) confirmedListingId = String(pubRes.listingId);
      if (pubRes?.stopAttempt) {
        stepLog.appendJSONL(nome, 'robe', {attempt:attId,step:'publish_not_clicked',reason:pubRes.reason});
        throw new Error(pubRes.publishClicked === true ? 'publish_not_confirmed' : 'publish_click_unconfirmed');
      }
      if (robeRailHandle && pubRes?.ok && (pubRes.publishClicked !== true || (robeRailHandle.direct ? pubRes.nativePublicationEvidence !== true : pubRes.proxySent !== true) || (!pubRes.listingId && pubRes.nativePublicationEvidence !== true))) {
        throw new Error('publish_transport_unconfirmed');
      }
      if(pubRes?.ok&&pubRes.publishClicked===true&&(pubRes.proxySent||pubRes.nativePublicationEvidence)&&!pubRes.robeClosed&&(pubRes.listingId||pubRes.nativePublicationEvidence)){await manifestStore.update(nome,m=>({...m,lastRobeSubmission:{listingId:pubRes.listingId||null,confirmedAt:Date.now(),confirmation:pubRes.confirmation||'graphql_transport',via:pubRes.proxySent?'phone_proxy':'direct_native',approvalState:'not_checked',city:cidadePerfil,title:titulo}}));}
      if (pubRes && pubRes.robeClosed === true) {
        // Transporte confirmado não depende de aprovação comercial do anúncio.
        try { await flowAlertFlags.clearProxyPublishError(nome); } catch {}
        published = true;
        robeRailHandle = null;
        page = null;
        if (!accountBrowser) throw new Error('publish_not_confirmed');
        const pages = await accountBrowser.pages().catch(() => []);
        page = pages.find(pg => /facebook\.com\/messages/i.test(pg.url())) || pages[0] || { browser: () => accountBrowser };
        postPublishSource = page;
        await manifestStore.update(nome, m => {
          m = m || {};
          m.lastRobeSubmission = { listingId: pubRes.listingId, confirmedAt: Date.now(), via: 'phone_proxy', approvalState: 'not_checked' };
          return m;
        });
        stepLog.appendJSONL(nome, 'robe', {
          attempt: attId, step: 'publish_submission_confirmed',
          listingId: pubRes.listingId, confirmation: 'facebook_create_response_via_proxy',
          approvalState: 'not_checked'
        });
        published = true;
        break;
      }
      if (pubRes && pubRes.proxyRequired === true && pubRes.proxySent !== true) {
        const err = new Error(String(pubRes.reason || 'proxy_publish_blocked'));
        err.PROXY_PUBLISH = true;
        throw err;
      }
      if (pubRes && pubRes.reason === 'limit_overlay') {
        await applyLimitPostingAndAbort({ page, nome, attId, where: 'publish_race', overlaySnapshot: pubRes.overlay });
      }

      // Publicado: mantém a aba aberta para pós-publish (upsell + ID doc 1x/dia).
      if (!(pubRes && pubRes.publishClicked === true)) {
        stepLog.appendJSONL(nome, 'robe', { attempt: attId, step: 'publish_not_clicked', reason: pubRes && pubRes.reason || 'none' });
        await sleep(800);
        continue;
      }
      if (pubRes && pubRes.ok) {
        try { await flowAlertFlags.clearProxyPublishError(nome); } catch {}
        published = true;
        break;
      }
      const ev1 = await waitPublishedEvidence(page, titulo, { maxMs: 8000 });
      if (ev1) stepLog.appendJSONL(nome, 'robe', {attempt:attId,step:'publish_unconfirmed_text_hint',confirmed:false});
      const late2Probe = await fastDetectPostingLimit(page, { timeoutMs: 1200 });
      if (late2Probe && late2Probe.found) {
        await applyLimitPostingAndAbort({ page, nome, attId, where: 'late_fallback_fast_probe', overlaySnapshot: late2Probe });
      }
      break;
    }
    if (!published) {
      stepLog.appendJSONL(nome, 'robe', { attempt: attId, step: 'publish_fail_final' });
      logger.warn('[ROBE] Publicação não confirmada', { nome, titulo });
      throw new Error('publish_not_confirmed');
    }

    const publishedAt = Date.now();
    stepLog.appendJSONL(nome, 'robe', { attempt: attId, step: 'publish_ok', publishedAt,
      formElapsedMs:composePlan?.startedAt?publishedAt-composePlan.startedAt:null,
      softTargetMinMs:ROBE_POST_COMPOSE_MIN_MS,softTargetMaxMs:ROBE_POST_COMPOSE_MAX_MS });
    if (batch) {
      // Publication has its own 20-minute watchdog. Confirmed post phases use
      // their existing long ceilings inside the separately authorized batch.
      clearTimeout(cycleTimer);
      for (const work of workPages) require('./interactionBudget').setPageDeadline(work, batch.deadlineAt);
    }
    try {
      const recorded = await listingHistory.store(nome).record({ title: titulo, city: cidadePerfil, location: localUsada,
        size: photoSize, publishedAt, listingId: confirmedListingId });
      stepLog.appendJSONL(nome, 'robe', { attempt: attId, step: 'listing_history_saved', ...recorded });
    } catch (error) {
      stepLog.appendJSONL(nome, 'robe', { attempt: attId, step: 'listing_history_write_error', reason: String(error.code || error.message) });
    }
    if (batch) {
      if (fotoNome) {
        await fotos.markPostedAndMaybeDelete(nome, fotoNome, Array.isArray(workingNames) ? workingNames.slice() : [], photoDeletePolicy);
        photoCommitted = true;
      }
      await manifestStore.update(nome, m => { m.ultimaPostagemRobe = publishedAt; return m; });
      await robeRailHandle?.confirmPublication?.();
    }
    let publicationHistorySaved = false;
    try {
      const recorded = await createPublishedHistoryStore(nome).record(titulo, publishedAt);
      publicationHistorySaved = true;
      stepLog.appendJSONL(nome, 'robe', { attempt: attId, step: 'published_history_saved', ...recorded });
    } catch (error) {
      stepLog.appendJSONL(nome, 'robe', { attempt: attId, step: 'published_history_error', reason: error.code || 'history_write_failed' });
    }
    try { await require('./manifestStore').update(nome, m => require('./loginFlowState').authenticated(m)); } catch {}

    try { await flowAlertFlags.clearRobePostError(nome); } catch {}
    try { await flowAlertFlags.clearProxyPublishError(nome); } catch {}

    // Confirmar localização usada (após publicar — mantém)
    try { await confirmUsedByLocationScope(cidadePerfil, localUsada, selectedLocation.scope); } catch {}

    if(browser.__ctUnifiedDirect?.ui.pending()){
      // The publication and local ledger are complete. Only now may Virtus
      // navigate the principal tab; the next announcement remains in this batch.
      await browser.__ctUnifiedDirect.ui.checkpoint();
      if(page&&!page.isClosed()&&!/\/marketplace\/you\/selling/.test(page.url()))await page.goto('https://www.facebook.com/marketplace/you/selling',{waitUntil:'domcontentloaded',timeout:120000});
    }

    // Pós-publish: dismiss upsell + verificação ID documento (1x/dia). Nunca invalida publish_ok.
    if (page && !require('./robeBatchSignal').pending(browser)) {
      try {
        const idRes = await robePostPublishId.runRobeAutoId({
          page,
          nome,
          titulo,
          city: cidadePerfil,
          deadlineAt: Date.now() + (robePostPublishId.BUDGET_TOTAL_MS || 420000)
        });
        postPublishIdResult = idRes && typeof idRes === 'object' ? idRes : null;
        stepLog.appendJSONL(nome, 'robe', {
          attempt: attId,
          step: 'post_publish_id',
          ok: !!(idRes && idRes.ok),
          skipped: !!(idRes && idRes.skipped),
          marked: !!(idRes && idRes.marked),
          marketplacePhoneConfirm: !!(idRes && idRes.marketplacePhoneConfirm),
          humanRequired: !!(idRes && idRes.humanRequired),
          identityRequired: idRes?.identityRequired === true,
          technicalError: idRes?.technicalError === true,
          reason: (idRes && (idRes.reason || idRes.error)) || null
        });
        if (idRes && idRes.marketplacePhoneConfirm === true) {
          preserveCreatePageForHuman = true;
          stepLog.appendJSONL(nome, 'robe', {
            attempt: attId,
            step: 'post_publish_renew',
            skipped: true,
            reason: 'marketplace_phone_confirm'
          });
        }
      } catch (eId) {
        stepLog.appendJSONL(nome, 'robe', {
          attempt: attId,
          step: 'post_publish_id_err',
          err: String((eId && eId.message) || eId).slice(0, 220)
        });
      }
      // Não inicia outra etapa quando o ID exige intervenção ou falhou.
      const blockAfterId = postPublishIdResult && (postPublishIdResult.marketplacePhoneConfirm === true || postPublishIdResult.humanRequired === true || postPublishIdResult.identityRequired === true || batch && postPublishIdResult.marked === true);
      if (blockAfterId) stepLog.appendJSONL(nome, 'robe', { attempt: attId, step: 'post_publish_renew', skipped: true, reason: 'id_not_completed' });
      // O gate de horário da renovação roda antes de abrir o navegador isolado.
      if (!blockAfterId && !require('./robeBatchSignal').pending(browser) && (!batch || batch.last)) {
        try {
          await robePostPublishRenew.runRobeAutoRenewSafe({
            page,
            nome,
            attId,
            deadlineAt: Date.now() + (robePostPublishRenew.BUDGET_TOTAL_MS || (35 * 60 * 1000))
          });
        } catch {}
      }
      if (postPublishIdResult && postPublishIdResult.marketplacePhoneConfirm === true) {
        stepLog.appendJSONL(nome, 'robe', { attempt: attId, step: 'post_publish_anuncio', skipped: true, reason: 'marketplace_phone_confirm' });
      } else if ((!batch || batch.last) && !blockAfterId && !require('./robeBatchSignal').pending(browser)) {
        try {
          const deadline = Date.now() + (anuncioFlow.BUDGET_TOTAL_MS || (15 * 60 * 1000));
          const runAnuncio = work => anuncioFlow.runAuto({ page: work, nome, deadlineAt: deadline });
          const anuncioEnabled = require('./serverConfig').readServerConfigEffective().anuncio?.enabled === true;
          const anuncioRes = page === postPublishSource && anuncioEnabled
            ? await require('./isolatedAccountFlow').run({ page, nome, kind: 'anuncio', deadlineAt: deadline }, runAnuncio)
            : await runAnuncio(page);

          try { await flowAlertFlags.settleAnuncioError(nome, anuncioRes); } catch {}
          stepLog.appendJSONL(nome, 'robe', {
            attempt: attId,
            step: 'post_publish_anuncio',
            ok: !!(anuncioRes && anuncioRes.ok),
            skipped: !!(anuncioRes && anuncioRes.skipped),
            reason: (anuncioRes && anuncioRes.reason) || null
          });
        } catch (eAnuncio) {
          try {
            await flowAlertFlags.setAnuncioError(nome, {
              reason: 'anuncio_error',
              text: String((eAnuncio && eAnuncio.message) || eAnuncio).slice(0, 400)
            });
          } catch {}
          stepLog.appendJSONL(nome, 'robe', {
            attempt: attId,
            step: 'post_publish_anuncio_err',
            err: String((eAnuncio && eAnuncio.message) || eAnuncio).slice(0, 220)
          });
        }
      }
    } else {
      const reason=require('./robeBatchSignal').pending(browser)?'inbound_during_batch':'page_gone';
      stepLog.appendJSONL(nome, 'robe', { attempt: attId, step: 'post_publish_id', skipped: true, reason });
      stepLog.appendJSONL(nome, 'robe', { attempt: attId, step: 'post_publish_renew', skipped: true, reason });
      stepLog.appendJSONL(nome, 'robe', { attempt: attId, step: 'post_publish_anuncio', skipped: true, reason });
    }

    if (batch && published && !require('./robeBatchSignal').pending(browser) && !preserveCreatePageForHuman && page && postPublishIdResult?.ok !== false && !postPublishIdResult?.humanRequired && !postPublishIdResult?.marked) {
      // A confirmed item returns to the seller screen before the next form.
      const seller = require('./marketplaceSellerSession');
      if (!seller.sellingUrl(page.url())) {
        await require('./uiCadence').wait(page, jitter(1500,2500));
        await page.goto('https://www.facebook.com/marketplace/you/selling', { waitUntil: 'domcontentloaded', timeout: 120000 });
      }
      try { stepLog.appendJSONL(nome, 'robe', { attempt: attId, step: 'listing_click_history_observed', ...await listingHistory.refreshFromPage(page, nome) }); }
      catch (error) { stepLog.appendJSONL(nome, 'robe', { attempt: attId, step: 'listing_click_history_error', reason: String(error.code || error.message) }); }
    }
    let postManagementRateLimited = false;
    if ((!batch || batch.last && !postPublishIdResult?.marked) && !require('./robeBatchSignal').pending(browser) && published && page && page !== postPublishSource && !preserveCreatePageForHuman &&
        postPublishIdResult?.humanRequired !== true && postPublishIdResult?.ok !== false) {
      const deadlineAt = Math.min(batch?.deadlineAt || cycleDeadline, Date.now() + SESSION_LIMIT_MS);
      const postConfig = serverConfig.readServerConfigEffective().robe;
      for (const [kind, run, prefix] of [
        ['pruneZeroClicks', pruneZeroClicks, 'prune_zero_clicks'],
        ['renewEngaged', renewEngaged, 'renew_engaged']
      ]) {
        try {
          if (kind === 'pruneZeroClicks' && !publicationHistorySaved) {
            stepLog.appendJSONL(nome, 'robe', { attempt: attId, step: 'prune_zero_clicks_skipped', reason: 'publication_history_unavailable' });
            continue;
          }
          const result = await run(page, {
            account: nome, confirmed: true, config: postConfig[kind], deadlineAt,
            onEvent: row => stepLog.appendJSONL(nome, 'robe', { attempt: attId, ...row })
          });
          if (result.skipped) stepLog.appendJSONL(nome, 'robe', {
            attempt: attId, step: `${prefix}_skipped`, reason: result.reason, surface: result.surface
          });
          if (result.reason === 'rate_limited') {
            postManagementRateLimited = true;
            rateLimitedHit = true;
            await require('./accountRateLimitGuard').trip(page,nome, { source: prefix, onEvent: row => stepLog.appendJSONL(nome, 'robe', { attempt: attId, ...row }) });
            break;
          }
        } catch (error) {
          if (postManagementRateLimited) throw error;
          stepLog.appendJSONL(nome, 'robe', {
            attempt: attId, step: `${prefix}_done`, reason: error.code || 'post_management_error'
          });
        }
      }
    }

    if(browser.__ctUnifiedDirect?.ui.pending())await browser.__ctUnifiedDirect.ui.checkpoint();
    // Optional navigation yields to a CT reply already queued for this account.
    if ((!batch || batch.last && !postPublishIdResult?.marked) && !require('./robeBatchSignal').pending(browser) && postNavigation && !postManagementRateLimited && !preserveCreatePageForHuman && published && page && page !== postPublishSource && postPublishIdResult?.humanRequired !== true && postPublishIdResult?.ok !== false) {
      try {
        await robeNavigationFlow.runStandaloneRoute(page, {
          ...(browser.__ctUnifiedDirect?{allowed:()=>browser.__ctUnifiedDirect.ui.pending()===0}:{}),
          onEvent: row => stepLog.appendJSONL(nome, 'robe', { attempt: attId, ...row })
        });
      } catch (error) {
        stepLog.appendJSONL(nome, 'robe', { attempt: attId, step: 'navigation_warning', reason: 'post_publish_route_incomplete', cause: String(error.code || error.name || 'navigation_failed') });
      }
    }
    if (!batch && !preserveCreatePageForHuman) {
      try { if (page !== postPublishSource) await closeAccountWorkPage(accountBrowser, page); } catch {}
      page = null;
    }

    // COMMIT no índice de fotos — somente após confirmação de publicação
    if (published) {
      try {
        if (fotoNome && !photoCommitted) {
          const allWorkingProfiles = Array.isArray(workingNames) ? workingNames.slice() : [];
          await fotos.markPostedAndMaybeDelete(nome, fotoNome, allWorkingProfiles, photoDeletePolicy);
        }
      } catch (e) {
        stepLogArr.push(`[${nome}] markPostedAndMaybeDelete no catch/erro: ${e && e.message || e}`);
      }
    }

    // IMPORTANTE: Grava ultimaPostagemRobe via manifestStore
    await manifestStore.update(nome, m => {
      m.ultimaPostagemRobe = Date.now();
      if(m.lastRobeSubmission){m.lastRobeSubmission.city=cidadePerfil;m.lastRobeSubmission.title=titulo;}
      return m;
    });

    // LOG: evento de sucesso (uma mensagem por account/turno já é suficiente)
    try { await logIssue(nome, 'robe_success', 'Publicação concluída com sucesso.'); } catch {}
    try { await flowAlertFlags.clearRobePostError(nome); } catch {}

  // Contrato atual (enterprise):
  // - "postedBy" só é commitado quando há publicação confirmada (published=true).
  // - em falha/abort sem publicação, apenas liberamos a reserva para não travar o pool.
  // Isso evita "esgotar" fotos por retentativas/erros técnicos.
  } catch (e) {
    publicationUncertain=publicationUncertain||e?.publicationUncertain===true;
    if (page?.__ctRobeRateLimited || e?.ROBE_RATE_LIMITED === true || /marketplace_rate_limit_1675004|\b1675004\b/.test(String(e?.message || ''))) {
      rateLimitedHit = true;
      if (!page?.__ctRobeRateLimitedPersisted && e?.ROBE_RATE_LIMITED !== true) await require('./accountRateLimitGuard').trip(page,nome, { source: 'publish_rate_limit', onEvent: row => stepLog.appendJSONL(nome, 'robe', { attempt: attId, ...row }) });
      return { ok: published, published, city: cidadePerfil, reason: 'rate_limited', batchStop: 'rate_limited', postPublishId: postPublishIdResult };
    }
    if(!postFlowStarted&&e?.message==='proxy_runtime_recovery_priority'){
      abortedByRuntimeRecovery=true;
      return {ok:false,skipped:true,published:false,reason:'proxy_runtime_recovery_priority'};
    }
    if (!published && e?.message === 'proxy_job_canceled' && require('./carrierV2/indexClient').isClosing(nome)) {
      abortedByClose = true;
      stepLog.appendJSONL(nome, 'robe', { attempt: attId, step: 'canceled_before_chair', reason: 'profile_closing' });
      return { ok: false, canceled: true, reason: 'profile_closing', published: false };
    }
    if (e && (e.message === 'publish_duplicate' || e.message === 'publish_rejected')) {
      const outcome = e.message;
      stepLog.appendJSONL(nome, 'robe', { attempt: attId, step: 'publish_business_outcome', outcome, published: false });
      try { await flowAlertFlags.clearRobePostError(nome); } catch {}
      try { await flowAlertFlags.clearProxyPublishError(nome); } catch {}
      try {
        if (page) postPublishIdResult = await require('./robePostAttemptChecks').run({ page, nome, titulo: '', attId });
      } finally {
        if (fotoNome) await fotos.releaseReservation(nome, fotoNome).catch(() => {});
      }
      return { ok: false, skipped: true, reason: outcome, published: false, postPublishId: postPublishIdResult, log: stepLogArr };
    }
    logger.error('Erro em fluxo Robe', { nome }, e);
    if (page && /^(?:robe_(?:location|category|condition|optional_field)_|photo_upload_unconfirmed:|create_form_not_ready|publish_(?:not_confirmed|click_unconfirmed)|compose_control_not_ready:)/.test(String(e?.message || ''))) {
      try {
        const evidence = await require('./robeFailureEvidence').read(page);
        stepLog.appendJSONL(nome, 'robe', { attempt: attId, step: 'robe_failure_evidence', error: String(e.message).slice(0, 180), evidence });
      } catch (captureError) {
        stepLog.appendJSONL(nome, 'robe', { attempt: attId, step: 'robe_failure_capture_unavailable', error: String(captureError?.message || captureError).slice(0, 180) });
      }
    }
    if (e && e.LIMIT_POSTING === true) {
      limitPostingHit = true;
      // Nada mais além de já ter pausado/logado/fechado
      return { ok: false, error: LIMIT_POSTING_REASON, limitPosting: true };
    }
    // Contrato ops: MKT / login_required sobem pro worker. NÃO engolir como robe_error.
    if (e && e.ROBE_MARKETPLACE_DISABLED === true) {
      marketplaceDisabledAbort = true;
      try { if (page) await safeClosePage(page); } catch {}
      page = null;
      try {
        stepLog.appendJSONL(nome, 'robe', {
          attempt: attId,
          step: 'marketplace_disabled_close_create',
          reason: String((e && e.message) || '').slice(0, 220)
        });
      } catch {}
      throw e;
    }
    if (e && e.ROBE_LOGIN_REQUIRED === true) {
      preserveCreatePageForHuman = true;
      try {
        stepLog.appendJSONL(nome, 'robe', {
          attempt: attId,
          step: 'login_required',
          reason: String((e && e.message) || '').slice(0, 220)
        });
      } catch {}
      throw e;
    }

    try { await require('./mobilePublishProxy').endCreation(page); } catch {}
    const errMsg = (e && e.message) ? e.message : String(e);
    if (e && e.PROXY_PUBLISH === true) {
      try {
        await flowAlertFlags.setProxyPublishError(nome, {
          reason: String(errMsg || 'proxy_publish_blocked').slice(0, 140),
          text: 'Publicacao nao saiu na rede movel. Nao foi enviada pelo Wi-Fi.'
        });
      } catch {}
    }
    stepLogArr.push(`[${nome}] ERRO: ${errMsg}`);
    stepLog.appendJSONL(nome, 'robe', { attempt: attId, step: 'error', err: (e && e.message) || String(e) });

    // Tipo de issue (no-photo vs erro geral)
    const isNoPhoto = /sem foto dispon[ií]vel/i.test(errMsg);
    const isMarketplaceRateLimit = errMsg.includes(MARKETPLACE_RATE_LIMIT_ERR) || /1675004/.test(errMsg);
    const retryRecoverable=require('./robeItemRetry').canRetry({error:errMsg,published,publicationUncertain});
    const retryPending=batch?.retryManaged&&retryRecoverable&&batch.retryAttempt<batch.retryMaxAttempts;
    const issueType = isNoPhoto ? 'robe_no_photo' : 'robe_error';
    if (published === true) {
      try { await flowAlertFlags.clearRobePostError(nome); } catch {}
    } else if (!retryPending&&flowAlertFlags.shouldMarkRobePostError({
      started: postFlowStarted,
      published: false,
      limitPosting: limitPostingHit === true || !!(e && e.LIMIT_POSTING === true),
      loginRequired: !!(e && e.ROBE_LOGIN_REQUIRED === true),
      marketplaceDisabled: !!(e && e.ROBE_MARKETPLACE_DISABLED === true),
      rateLimit: isMarketplaceRateLimit,
      noPhoto: isNoPhoto,
      proxyPublish: !!(e && e.PROXY_PUBLISH === true)
    })) {
      try {
        await flowAlertFlags.setRobePostError(nome, {
          reason: String(errMsg || 'robe_post_error').slice(0, 140),
          text: `Postagem nao concluiu: ${String(errMsg || 'robe_post_error').slice(0, 320)}`
        });
      } catch {}
    }

    // Registra issue (silencioso)
    try { await logIssue(nome, issueType, errMsg); } catch {}

    // PATCH MILITAR — Se houve limit_posting neste ciclo, retorna imediatamente sem aplicar cooldown curto.
    if (limitPostingHit) return { ok:false, error:LIMIT_POSTING_REASON, limitPosting:true };

    // Cooldown: sucesso usa robePauseMs (90–150 do servidor). Rate-limit curto. Chrome doente: settle curto + flag para curar/reabrir. Outro erro técnico: mesmo relógio do servidor.
    try {
      if (isMarketplaceRateLimit) {
        await manifestStore.update(nome, (m) => {
          m = m || {};
          if (m.robePauseReason === LIMIT_POSTING_REASON) delete m.robePauseReason;
          return m;
        });
      }
      if(!batch){
      const isChromeSick = (e && e.CHROME_SICK === true) || isChromeProtocolSickError(errMsg);
      const isQueueEmpty = errMsg.includes('robe_v2_queue_empty');
      const pause = isQueueEmpty
        ? 60 * 1000
        : isMarketplaceRateLimit
        ? (2 + Math.floor(Math.random() * 4)) * 60 * 1000
        : isChromeSick
          ? (2 + Math.floor(Math.random() * 3)) * 60 * 1000
          : (robePauseMsSafe > 0 ? robePauseMsSafe : ((25 + Math.floor(Math.random() * 26)) * 60 * 1000));
      await manifestStore.update(nome, m => {
        m.robeCooldownUntil = Math.max(Date.now()+pause,require('./marketplaceIdentityState').holdUntil(m));
        return m;
      });
      cooldownApplied = true;
      try {
        const reason = isQueueEmpty
          ? 'fila_vazia_retry_curto'
          : isMarketplaceRateLimit
          ? 'rate_limit_curto_retry'
          : (isChromeSick ? 'chrome_sick_settle' : 'erro_tecnico_config');
        await logIssue(nome, 'robe_error', `Erro técnico (${reason}); cooldown ${Math.ceil(pause/60000)}min: ${errMsg}`);
      } catch {}
      }
    } catch {}

    // Em falha: NÃO consumir foto como "postada". Apenas libera a reserva para evitar lock/stuck.
    // Se a foto foi realmente publicada, o commit ocorre no caminho de sucesso (published=true).
    // Se falhou após upload (fotoUploaded=true), permitir reuso é preferível a "esgotar" foto por conta por falhas técnicas.
    try {
      if (fotoNome) await fotos.releaseReservation(nome, fotoNome);
    } catch {}

    return { ok: false, published,publicationUncertain, city: cidadePerfil, postPublishId: postPublishIdResult, error: errMsg,
      retryable:batch?.retryManaged?retryRecoverable:isMarketplaceRateLimit,errorCode: isMarketplaceRateLimit ? MARKETPLACE_RATE_LIMIT_ERR : null,
      chromeSick: (e && e.CHROME_SICK === true) || isChromeProtocolSickError(errMsg), log: stepLogArr };

  } finally {
    clearTimeout(cycleTimer);
    for (const work of workPages) {
      require('./interactionBudget').clearPageDeadline(work);
      delete work.__ctRobeRateLimited;
      delete work.__ctRobeRateLimitedPersisted;
    }
    if (dialogHandler) for (const work of workPages) work.removeListener?.('dialog', dialogHandler);
    if (robeRailHandle && !batch) {
      try { await robeRailHandle.destroy(); } catch {}
      robeRailHandle = null;
    }
    // Sempre liberar a reserva quando não houve publicação confirmada.
    // (Isso evita que uma foto fique reservada indefinidamente para uma conta e bloqueie o pool para outras.)
    try {
      if (fotoNome && !published) await fotos.releaseReservation(nome, fotoNome);
    } catch {}

    // ABORTO ABSOLUTO: Não executa nada pós-fluxo ao detectar limit_posting
    if(abortedByRuntimeRecovery){
      stepLog.appendJSONL(nome,'robe',{attempt:attId,step:'yielded_before_chair',reason:'proxy_runtime_recovery_priority'});
      return {ok:false,skipped:true,published:false,reason:'proxy_runtime_recovery_priority'};
    }
    if (limitPostingHit) {
      try { if (page) await safeClosePage(page, { nome, reason: 'limit_posting' }); } catch {}
      try { await sweepAboutBlankPages(browser, { nome }); } catch {}
      return { ok: false, error: LIMIT_POSTING_REASON, limitPosting: true };
    }

    // login_required: preserva aba create. MKT: create já fechada; sem cooldown técnico.
    if (preserveCreatePageForHuman) {
      try {
        stepLog.appendJSONL(nome, 'robe', { attempt: attId, step: 'end_preserve_create_page', success: false });
      } catch {}
      // Preserva create, mas limpa about:blank extras.
      try { await sweepAboutBlankPages(browser, { keepPage: page, nome }); } catch {}
      logger.info(`[ROBE][startRobe] FIM: preserve_create_page (remediação)`, { nome });
    } else if (marketplaceDisabledAbort) {
      try { if (page) await safeClosePage(page, { nome, reason: 'marketplace_disabled' }); } catch {}
      page = null;
      try { await sweepAboutBlankPages(browser, { keepPage: null, nome }); } catch {}
      try {
        stepLog.appendJSONL(nome, 'robe', { attempt: attId, step: 'end_marketplace_disabled', success: false });
      } catch {}
      logger.info(`[ROBE][startRobe] FIM: marketplace_disabled (create fechada → humano aba0)`, { nome });
    } else {
      // Cooldown padrão: Sempre após post (sucesso ou erro), aplica 25–50min. NUNCA penalidade/backoff especial.
      // Exceção: abortedByCooldown => não alterar (cooldown já estava ativo).
      try {
        if (!batch && !abortedByCooldown && !abortedByClose && !cooldownApplied && !limitPostingHit && !rateLimitedHit) {
          const pause = robePauseMsSafe > 0 ? robePauseMsSafe : ((25 + Math.floor(Math.random() * 26)) * 60 * 1000);
          await manifestStore.update(nome, m => {
            m.robeCooldownUntil = Math.max(Date.now()+pause,require('./marketplaceIdentityState').holdUntil(m));
            return m;
          });
        }
      } catch (err) {
        stepLogArr.push(`[${nome}] ERRO ao atualizar cooldown: ${err && err.message || err}`);
      }

      // OPCIONAL RECOMENDADO: logging do beforeunload dialog
      try {
        if (sawBeforeUnloadDialog)
          await logIssue(nome, 'robe_error', 'beforeunload dialog detectado; fechamento forçado');
      } catch {}

      if (page && !batch) {
        try {
          if (page !== postPublishSource) {
            if (accountBrowser) await closeAccountWorkPage(accountBrowser, page);
            else await safeClosePage(page, { nome, reason: 'robe_end' });
          }
          logger.info(`[ROBE] Aba fechada no finalmente`, { nome });
        } catch {}
      }
      // Varredura final anti-fantasma (retries de create que sobraram)
      if (!batch) try { await sweepAboutBlankPages(browser, { keepPage: null, nome }); } catch {}

      stepLog.appendJSONL(nome, 'robe', { attempt: attId, step: 'end', success: !!published });
      logger.info(`[ROBE][startRobe] FIM: ${published ? 'success' : 'fail'}`, { nome, published, logs: stepLogArr });
    }
  }

  return { ok: published, published, city: cidadePerfil, log: stepLogArr, postPublishId: postPublishIdResult,
    batchStop: rateLimitedHit ? 'rate_limited' : preserveCreatePageForHuman || postPublishIdResult?.humanRequired || postPublishIdResult?.marked || postPublishIdResult?.identityRequired ? 'id_or_human_required' : null };
}

// --------------------------------------------------
// Filtragem de fila/fila global militar
function robeQueueFilter(nome) {
  // Sem estado local; worker decide sobre frozen/controle de fila
  return true;
}

// --------------------------------------------------

let v5SyncPromise=null,v5SyncAt=0,v5Snapshot=null;
async function syncRobeV5Assignments({force=false}={}){
 const cfg=serverConfig.readServerConfigEffective();if(cfg.robe?.workMode!=='v5_accounts')return null;
 if(v5SyncPromise)return v5SyncPromise;if(!force&&v5Snapshot&&Date.now()-v5SyncAt<3000)return v5Snapshot;
 v5SyncPromise=(async()=>{const v5=require('./robeV5'),accounts=await v5.roster({fresh:force});let state=readRobeV2QueueState();
 const preview=v5.view(state,cfg,accounts);
 if(!preview.persisted)state=await withRobeV2QueueLock(s=>{v5.reconcile(s,cfg,accounts);return s});
 v5Snapshot=v5.view(state,cfg,accounts);v5SyncAt=Date.now();return v5Snapshot;
 })();try{return await v5SyncPromise}finally{v5SyncPromise=null}
}
module.exports = {
  BUDGET_TOTAL_MS,
  syncRobeV5Assignments,
  startRobe,
  robeQueueFilter,
  robeV2WarmupNow,
  // Exportado para permitir que Robe de veículos consuma a fila V2/V3 também.
  pickPostingCityForRunV2,
  pickPostingSlotForRunV2,
  allocatePmgSlots,
  allocateWeightedCounts,
  buildRobeV4CityPlan,
  computeRobeV2Counts,
  formatRobeQueueItemLabel,
  robeV2RegenClaimIsStale,
  scheduleRobeV2Regeneration
};
