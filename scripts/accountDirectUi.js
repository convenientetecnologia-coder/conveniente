'use strict';

// Cooperative ownership of one account page. Capture listeners do not acquire
// this gate; only code that reads/navigates/types on the page does.
function create({ onEvent = () => {} } = {}) {
  let work = null, running = 0, closing = false;
  const ready = [], waiters = [];
  const event = row => { try { onEvent(row); } catch {} };
  const retry = () => ({ ok: false, error: 'delta_runtime_not_ready', reason: 'account_page_owned', retryable: true });
  function wake() { for (const resolve of waiters.splice(0)) resolve(); }
  function settle(row, action) {
    running++;
    return Promise.resolve().then(action).then(row.resolve, row.reject).finally(() => { running--; wake(); });
  }
  async function acquireWork() {
    if (closing || work) throw Error('account_direct_work_busy');
    const token = {}; work = token;
    while (running) await new Promise(resolve => waiters.push(resolve));
    if (closing || work !== token) throw Error('account_direct_ui_closed');
    event({ event: 'account_direct_work_acquired' });
    let released = false;
    return async () => {
      if (released) return; released = true;
      if (work !== token) return;
      // Keep ownership until all reply jobs actually settle. Never release a
      // page merely because a timeout raced a still-running Puppeteer action.
      while(ready.length&&!closing)await checkpoint();
      work = null; wake();
      event({ event: 'account_direct_work_released' });
    };
  }
  async function checkpoint() {
    if (!work || closing) return { serviced: 0 };
    let serviced = 0;
    while (ready.length && !closing && serviced<16) {
      const row = ready.shift();
      if (row.signal?.aborted) { row.reject(row.signal.reason || Error('aborted')); continue; }
      row.cleanup();
      event({ event: 'account_direct_reply_yield', waitingMs: Date.now() - row.at });
      await settle(row, row.action); serviced++;
      // Let the runtime's FIFO finish this job and present its next ready
      // reply before deciding the shared page can return to the next form.
      await new Promise(resolve=>setImmediate(resolve));
    }
    return { serviced };
  }
  function run(action, { reply = false, signal } = {}) {
    if (closing || signal?.aborted) return Promise.resolve(retry());
    if (work) {
      // Background observations must not occupy the runtime FIFO while a
      // reply queued behind them is waiting for a safe publication boundary.
      if (!reply) return Promise.resolve({ ...retry(), skipped: true });
      if (ready.length >= 64) return Promise.resolve({ ...retry(), reason: 'account_reply_queue_full' });
      return new Promise((resolve, reject) => {
        const row = { action, resolve, reject, signal, at: Date.now() };
        const abort = () => { const i = ready.indexOf(row); if (i >= 0) { ready.splice(i, 1); row.cleanup(); reject(signal.reason || Error('aborted')); } };
        row.cleanup = () => signal?.removeEventListener('abort', abort);
        ready.push(row); signal?.addEventListener('abort', abort, { once: true });
      });
    }
    // The Virtus serial queue remains the owner of ordering outside Robe.
    running++;
    return Promise.resolve().then(action).finally(() => { running--; wake(); });
  }
  function close() {
    closing = true;
    for (const row of ready.splice(0)) { row.cleanup(); row.resolve(retry()); }
    wake();
  }
  return { acquireWork, checkpoint, run, close, workActive: () => !!work, pending: () => ready.length, active: () => running };
}
module.exports = { create };
