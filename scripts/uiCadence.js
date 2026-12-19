'use strict';

const interactionBudget = require('./interactionBudget');
const interactionLease = require('./interactionLease');

const FACTOR = 8;
const CHECK_MS = 250;

function range(min, max = min) {
  const lower = Number(min);
  const upper = Number(max);
  if (!Number.isFinite(lower) || !Number.isFinite(upper) || lower < 0 || upper < lower) {
    throw RangeError('ui_cadence_invalid_range');
  }
  // Existing long page views already meet the requested dwell.
  const factor = lower >= 8000 ? 1 : FACTOR;
  return { min: Math.ceil(lower * factor), max: Math.ceil(upper * factor), factor };
}

function failure(code) {
  return Object.assign(Error(code), { code });
}

async function wait(page, ms, {
  clock = Date.now,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
  signal,
  guard = () => interactionLease.assert(page),
  deadlineAt = Infinity,
  reserveMs = 0
} = {}) {
  const requested = Math.max(0, Number(ms) || 0);
  const check = () => {
    signal?.throwIfAborted();
    if (page?.isClosed?.()) throw failure('ui_cadence_page_closed');
    guard();
  };
  const left = () => {
    const now = clock();
    return Math.min(deadlineAt - now, interactionBudget.timeout(page, Infinity, now));
  };
  check();
  if (left() < requested + reserveMs) throw failure('ui_cadence_budget_insufficient');
  const until = clock() + requested;
  while (clock() < until) {
    check();
    if (left() <= reserveMs) throw failure('ui_cadence_budget_insufficient');
    const chunk = Math.min(CHECK_MS, until - clock());
    if (!signal) {
      await sleep(chunk);
      continue;
    }
    let onAbort;
    try {
      const canceled = new Promise((_, reject) => {
        onAbort = () => reject(signal.reason || failure('ui_cadence_canceled'));
        signal.addEventListener('abort', onAbort, { once: true });
        if (signal.aborted) onAbort();
      });
      await Promise.race([sleep(chunk), canceled]);
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  }
  check();
  const remaining = left();
  if (remaining <= 0 || remaining < reserveMs) throw failure('ui_cadence_budget_insufficient');
  return requested;
}

async function pause(page, min, max = min, options = {}) {
  const bounds = range(min, max);
  const unit = Math.max(0, Math.min(1 - Number.EPSILON, Number((options.random || Math.random)()) || 0));
  const now = (options.clock || Date.now)();
  const remaining = Math.min((options.deadlineAt ?? Infinity) - now, interactionBudget.timeout(page, Infinity, now));
  // Leave time between drawing the interval and admitting the wait.
  const upper = Math.min(bounds.max, Math.floor(remaining - (options.reserveMs || 0) - 100));
  if (upper < bounds.min) throw failure('ui_cadence_budget_insufficient');
  return wait(page, bounds.min + Math.floor(unit * (upper - bounds.min + 1)), options);
}

module.exports = { FACTOR, CHECK_MS, range, wait, pause };
