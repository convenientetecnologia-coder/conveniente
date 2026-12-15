'use strict';
const os = require('node:os');

// CPU time deltas only. Never enumerate other Chrome profiles or read page data.
function create({ cores = os.cpus().length || 1, now = Date.now } = {}) {
  const samples = new WeakMap();
  let last, cpu = null, hot = 0, pressure = false;
  function read(total, idle) {
    const prev = last;
    last = { total, idle };
    if (!prev || total <= prev.total || idle < prev.idle) return;
    const fraction = (idle - prev.idle) / (total - prev.total);
    if (fraction > 1) return;
    cpu = Math.round((1 - fraction) * 100);
    hot = cpu >= 90 ? hot + 1 : 0;
    if (hot >= 2) pressure = true;
    if (cpu <= 72) pressure = false;
  }
  function poll() {
    let total = 0, idle = 0;
    for (const { times } of os.cpus()) {
      total += times.user + times.sys + times.irq + times.nice + times.idle;
      idle += times.idle;
    }
    read(total, idle);
  }
  async function sample(browser) {
    const ownership = browser.__ctProfileOwnership;
    const child = ownership ? ownership.childFor(browser) : browser.process?.();
    if (!child?.pid || !browser.isConnected?.() || browser.__ctPlannedLifecycleClose) return null;
    const session = await browser.target().createCDPSession();
    try {
      const { processInfo } = await session.send('SystemInfo.getProcessInfo');
      const at = now();
      if (!processInfo.some(p => p.type === 'browser' && p.id === child.pid) ||
          (ownership && ownership.childFor(browser) !== child)) return null;
      const previous = samples.get(browser);
      const counters = new Map(processInfo.filter(p => Number.isFinite(p.cpuTime)).map(p => [p.id, p.cpuTime]));
      samples.set(browser, { at, counters });
      if (!previous || at <= previous.at) return null;
      const ms = at - previous.at;
      const pct = seconds => Math.min(100, Math.round(seconds * 1000000 / (ms * cores)) / 10);
      let total = 0, peak = -1, top = null, topType = null;
      for (const p of processInfo) {
        const delta = p.cpuTime - previous.counters.get(p.id);
        if (!Number.isFinite(delta) || delta < 0) continue;
        total += delta;
        if (delta > peak) { peak = delta; top = p.id; topType = p.type; }
      }
      const model = processInfo.find(p => p.type === 'on_device_model.mojom.OnDeviceModelService');
      const modelPid = model?.id || null;
      return top === null ? null : { root: child.pid, top, topType, topCpu: pct(peak), cpu: pct(total), ms, modelPid };
    } finally { try { await session.detach(); } catch {} }
  }
  return { read, poll, sample, busy: () => pressure, snapshot: () => ({ cpu, pressure }) };
}

const guard = create();
function observe(controllers, append) {
  const lastReport = new WeakMap();
  let pos = 0, measuring = false;
  const report = data => { try { append({ ts: Date.now(), ...data }); } catch {} };
  function poll() {
    const before = guard.busy();
    try { guard.poll(); } catch { return; }
    if (before !== guard.busy()) report({ event: 'chrome_cpu_pressure', ...guard.snapshot() });
  }
  poll();
  const hostTimer = setInterval(poll, 4000);
  hostTimer.unref();
  // One request per worker at a time. Sampling is independent of launches and sends.
  const timer = setInterval(async () => {
    if (measuring) return;
    measuring = true;
    try {
      const list = [...controllers.values()].map(c => c.browser).filter(b =>
        b?.__ctProfileOwnership && !b.__ctPlannedLifecycleClose && b.isConnected?.());
      if (!list.length) return;
      const b = list[pos++ % list.length];
      const stats = await guard.sample(b);
      if (!stats || b.__ctPlannedLifecycleClose) return;
      const at = Date.now(), elapsed = at - (lastReport.get(b) || 0);
      if (elapsed < (stats.cpu >= 20 || guard.busy() || stats.modelPid ? 12000 : 60000)) return;
      lastReport.set(b, at);
      report({ event: 'chrome_cpu_sample', ...stats, hostCpu: guard.snapshot().cpu,
        purpose: b.__ctNetworkPurpose, phase: b.__ctVirtusDirectSession?.snapshot?.().phase });
    } catch { /* CDP may detach during an otherwise normal shutdown. */ }
    finally { measuring = false; }
  }, 2000);
  timer.unref();
  return () => { clearInterval(hostTimer); clearInterval(timer); };
}

module.exports = { create, observe, busy: guard.busy, snapshot: guard.snapshot };
