'use strict';

const MAX_BATCH_SIZE = 20;
const ITEM_BUDGET_MS = 1_200_000;
const POST_BUDGET_MS = 600_000;
// Existing phase ceilings, not mandatory waits: ID after each confirmed
// item; legacy renewal, account announcement and route tail once per batch.
const ID_BUDGET_MS = 420_000;
const FINAL_EXTRA_BUDGET_MS = POST_BUDGET_MS + 2_100_000 + 900_000 + 480_000;
const SETUP_BUDGET_MS = 300_000;
const BETWEEN_ITEM_BUDGET_MS = 40_000;
const DEFAULTS = Object.freeze({
  postsPerBatchMin: 3, postsPerBatchMax: 10,
  postingWindow: { enabled: true, startMinute: 420, endMinute: 1380 },
  price: { enabled: true, min: 0, max: 80, step: 10, zeroWeightPercent: 35 }
});
const localTime = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});
const integer = (value, fallback, min, max) => Number.isSafeInteger(Number(value)) && value !== null && value !== ''
  ? Math.max(min, Math.min(max, Number(value))) : fallback;
function normalize(raw = {}) {
  const w = raw.postingWindow || {}, p = raw.price || {};
  const a = integer(raw.postsPerBatchMin, DEFAULTS.postsPerBatchMin, 1, MAX_BATCH_SIZE);
  const b = integer(raw.postsPerBatchMax, DEFAULTS.postsPerBatchMax, 1, MAX_BATCH_SIZE);
  const min = integer(p.min, 0, 0, 1_000_000), max = integer(p.max, 80, 0, 1_000_000);
  return { postsPerBatchMin: Math.min(a, b), postsPerBatchMax: Math.max(a, b),
    postingWindow: { enabled: w.enabled !== false, startMinute: integer(w.startMinute, 420, 0, 1439), endMinute: integer(w.endMinute, 1380, 0, 1439) },
    price: { enabled: p.enabled !== false, min: Math.min(min, max), max: Math.max(min, max),
      step: integer(p.step, 10, 1, 1_000_000), zeroWeightPercent: integer(p.zeroWeightPercent, 35, 0, 100) } };
}
function validationErrors(raw = {}, existing = {}) {
  const errors = [], merged = { ...existing, ...raw,
    postingWindow: { ...existing.postingWindow, ...raw.postingWindow }, price: { ...existing.price, ...raw.price } };
  const check = (object, key, min, max, prefix) => {
    if (object[key] !== undefined && (!Number.isSafeInteger(object[key]) || object[key] < min || object[key] > max)) errors.push(`robe.${prefix}${key}_invalido`);
  };
  check(merged, 'postsPerBatchMin', 1, MAX_BATCH_SIZE, ''); check(merged, 'postsPerBatchMax', 1, MAX_BATCH_SIZE, '');
  if ((merged.postsPerBatchMin ?? DEFAULTS.postsPerBatchMin) > (merged.postsPerBatchMax ?? DEFAULTS.postsPerBatchMax)) errors.push('robe.postsPerBatch_ordem_invalida');
  for (const key of ['postingWindow', 'price']) {
    if (raw[key] !== undefined && (!raw[key] || typeof raw[key] !== 'object' || Array.isArray(raw[key]))) errors.push(`robe.${key}_invalido`);
    if (merged[key].enabled !== undefined && typeof merged[key].enabled !== 'boolean') errors.push(`robe.${key}.enabled_invalido`);
  }
  for (const k of ['startMinute', 'endMinute']) check(merged.postingWindow, k, 0, 1439, 'postingWindow.');
  if (merged.postingWindow.enabled !== false && merged.postingWindow.startMinute !== undefined && merged.postingWindow.startMinute === merged.postingWindow.endMinute) errors.push('robe.postingWindow_intervalo_vazio');
  check(merged.price, 'min', 0, 1_000_000, 'price.'); check(merged.price, 'max', 0, 1_000_000, 'price.');
  check(merged.price, 'step', 1, 1_000_000, 'price.'); check(merged.price, 'zeroWeightPercent', 0, 100, 'price.');
  if ((merged.price.min ?? 0) > (merged.price.max ?? 80)) errors.push('robe.price_ordem_invalida');
  return errors;
}
function windowOpen(config, now = Date.now()) {
  const w = normalize(config).postingWindow;
  if (!w.enabled) return true;
  const p = Object.fromEntries(localTime.formatToParts(now).map(x => [x.type, x.value]));
  const minute = Number(p.hour) * 60 + Number(p.minute);
  return w.startMinute < w.endMinute ? minute >= w.startMinute && minute < w.endMinute
    : w.startMinute > w.endMinute && (minute >= w.startMinute || minute < w.endMinute);
}
function drawCount(config, random = Math.random) {
  const c = normalize(config);
  return c.postsPerBatchMin + Math.floor(random() * (c.postsPerBatchMax - c.postsPerBatchMin + 1));
}
function drawPrice(config, random = Math.random) {
  const p = normalize(config).price;
  if (!p.enabled) return 0;
  const count = Math.floor((p.max - p.min) / p.step) + 1;
  if (count === 1) return p.min;
  const r = random();
  if (p.min === 0) {
    const zero = p.zeroWeightPercent / 100;
    if (r < zero || zero === 1) return 0;
    return p.step * (1 + Math.min(count - 2, Math.floor((r - zero) / (1 - zero) * (count - 1))));
  }
  return p.min + Math.min(count - 1, Math.floor(r * count)) * p.step;
}
function batchBudgetMs(count) {
  if (!Number.isSafeInteger(count) || count < 1 || count > MAX_BATCH_SIZE) throw Error('robe_batch_size_invalid');
  return count * (ITEM_BUDGET_MS + ID_BUDGET_MS + SETUP_BUDGET_MS) +
    FINAL_EXTRA_BUDGET_MS + Math.max(0, count - 1) * BETWEEN_ITEM_BUDGET_MS + 60_000;
}
function assertProxyCapability(plan, count) {
  batchBudgetMs(count);
  if (!(plan?.maxBatchSize >= count)) throw Error('cp2_batch_authority_upgrade_required');
  if (!(plan.itemMinSeconds * 1000 >= ITEM_BUDGET_MS && plan.itemIdSeconds * 1000 >= ID_BUDGET_MS &&
    plan.finalPhaseSeconds * 1000 >= FINAL_EXTRA_BUDGET_MS && plan.setupSeconds * 1000 >= SETUP_BUDGET_MS &&
    plan.betweenItemSeconds * 1000 >= BETWEEN_ITEM_BUDGET_MS && plan.marginSeconds >= 60)) throw Error('cp2_batch_budget_upgrade_required');
}

// Sequential execution is mandatory: a failed/unknown publication never
// authorizes another click. The caller owns one browser/lease for this turn.
async function executeBatch({ count, publish, between = async () => {}, shouldStop = async () => null, afterConfirmed = async () => null, onEvent = () => {} }) {
  const results = [];
  let reason = 'completed';
  try {
  for (let index = 0; index < count; index++) {
    const blocked = await shouldStop(index);
    if (blocked) { reason = blocked; break; }
    if (index) {
      await between(index);
      const canceled = await shouldStop(index);
      if (canceled) { reason = canceled; break; }
    }
    const result = await publish({ index, count, last: index === count - 1 });
    results.push(result);
    onEvent({ step: 'robe_batch_item_done', index: index + 1, target: count, confirmed: result?.published === true });
    if (result?.ok !== true || result?.published !== true || result?.batchStop) {
      reason = result?.batchStop || result?.error || result?.reason || 'publication_unconfirmed'; break;
    }
    const yieldReason=await afterConfirmed({index,result,completedCount:results.length,remaining:count-results.length});
    if(yieldReason&&index<count-1){reason=yieldReason;break;}
  }
  } catch (error) {
    error.batchSummary = { requested: count, publishedCount: results.filter(r => r?.published === true).length };
    onEvent({ step: 'robe_batch_interrupted', ...error.batchSummary, reason: String(error.code || error.message) });
    throw error;
  }
  const confirmed = results.filter(r => r?.published === true).length;
  return { ok: confirmed > 0 && results.every(r => r?.ok === true), complete: reason === 'completed' && confirmed === count, reason, requested: count, publishedCount: confirmed,
    partial: confirmed > 0 && confirmed < count, results, postPublishId: results.at(-1)?.postPublishId || null,
    error: results.at(-1)?.error || null };
}
module.exports = { DEFAULTS, MAX_BATCH_SIZE, ITEM_BUDGET_MS, POST_BUDGET_MS, ID_BUDGET_MS, FINAL_EXTRA_BUDGET_MS, SETUP_BUDGET_MS, BETWEEN_ITEM_BUDGET_MS, normalize, validationErrors, windowOpen, drawCount, drawPrice, batchBudgetMs, assertProxyCapability, executeBatch };
