'use strict';

const MINUTE = 60000;
const DRAIN_MS = 15000;

// Keep one budget for runtime startup and all local action queues. A held
// queue remains sealed until its owner stops it or explicitly rolls back.
async function prepare({
  runners, purpose, pending = () => false, state = () => ({}),
  clock = Date.now, random = Math.random, timeoutMs = DRAIN_MS
}) {
  const deadline = clock() + timeoutMs;
  const holds = [];
  const release = () => { for (const unlock of holds.splice(0)) unlock(); };
  const retry = (reason, retryAt = clock() + MINUTE) => {
    release();
    return {ok:false, reason, retryAt};
  };
  let timer;
  try {
    const ready = await Promise.race([
      Promise.all([...new Set(runners.filter(Boolean))]),
      new Promise((_,reject) => {
        timer = setTimeout(() => reject(Error('account_drain_timeout')), timeoutMs);
      })
    ]);
    clearTimeout(timer);
    const live = [...new Set(ready.filter(Boolean))];
    if (ready.some(r=>!r)) return retry('account_drain_unconfirmed');
    const reply = () => pending() || live.some(r => r.hasReplyPending?.());
    function deferHot() {
      if (!['publish','renew'].includes(purpose)) return;
      const now = clock(), s = state();
      if (s.workDeferredUntil > now) return retry('active_reply', s.workDeferredUntil);
      if (s.phase === 'hot' && s.lastInboundAt > 0 && now - s.lastInboundAt < 5*MINUTE && reply()) {
        return retry('active_reply', now + 5*MINUTE + Math.min(5*MINUTE, Math.floor(random()*(5*MINUTE+1))));
      }
    }
    const early = deferHot();
    if (early) return early;
    for (const runner of live) {
      const left = deadline - clock();
      if (left <= 0 || !runner.holdForHandoff) return retry('account_drain_unconfirmed');
      holds.push(await runner.holdForHandoff(left));
    }
    const late = deferHot();
    if (late) return late;
    if (reply()) return retry('account_reply_pending');
    return {ok:true,release};
  } catch (error) {
    return retry(error?.message === 'account_drain_timeout' ? 'account_drain_timeout' : 'account_drain_unconfirmed');
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {prepare,DRAIN_MS};
