// scripts/clusterMaster.js

const { spawn, spawnSync } = require('child_process');
const net = require('net');
const path = require('path');
const fs = require('fs');
const { planMemoryAndShards, planStickyGrow, calcLiveDesiredWorkerNodes, planFairReshuffle } = require('./memoryPlan.js');
const fileStore = require('./fileStore.js');
const logger = require('./logger.js');
const supervisor = require('./supervisor.js');
const provisionLock = require('./provisionLock.js');
const chromeMemorySweep = require('./chromeMemorySweep.js');
const chromeMotores = require('./chromeMotores.js');
const cellRegistry = require('./cellRegistry.js');
const cellForensic = require('./cellForensic.js');
const cellLifecycle = require('./cellLifecycle.js');
const { writeJsonLine, attachLineParser } = require('./cellNet.js');
const v8HeapGuard = require('./v8HeapGuard.js');
const indexProxyCoordinator = require('./carrierV2/indexCoordinator').instance();

function newMsgId() { return Math.random().toString(36).slice(2); }

function cellChannelAlive(child) {
  const socket = child && child.socket;
  return !!(child && !child.deadHandled && child.pid > 0 && socket &&
    !socket.destroyed && !socket.connecting &&
    Number(socket.__ctCellPid) === Number(child.pid) && cellRegistry.pidAlive(child.pid));
}

function cellLiveForStatus(child) {
  if (cellChannelAlive(child)) return true;
  const owner = child ? cellRegistry.tcpListenPid(child.port) : 0;
  return !!(owner > 0 && (cellLifecycle.isProvenCellEntryPid(owner) || cellLifecycle.isLikelyCellListenPid(owner)));
}

function resolveClusterSilentConsole() {
  try {
    if (logger && typeof logger.isSilentConsole === 'function') return !!logger.isSilentConsole();
  } catch {}
  return true;
}

// 4 slots. String 'ignore' sozinha some com o fd ipc.
function workerStdioSlots(silent) {
  const stdio = silent
    ? ['ignore', 'ignore', 'ignore', 'ipc']
    : ['inherit', 'inherit', 'inherit', 'ipc'];
  if (!Array.isArray(stdio) || stdio.length !== 4 || stdio[3] !== 'ipc') {
    throw new Error('CLUSTER_STDIO_FATAL: ipc obrigatorio em array de 4; string ignore proibida');
  }
  return stdio;
}

// NOVO: Algoritmo determinístico, justo, distribui round-robin lexicográfico.
// Balanceamento perfeito, diferença máxima 1 entre nodes.
function splitRoundRobinFair(names, blocks) {
  return planFairReshuffle({ names, nodes: Math.max(1, Number(blocks) || 1) }).nextShards;
}

// REMOVIDO splitInBlocks

function readNodeStatusFile(idx) {
  try {
    const file = path.join(__dirname, '..', 'dados', `status_node_${idx+1}.json`);
    if (!fs.existsSync(file)) return null;
    const stat = fs.statSync(file);
    const ageMs = Date.now() - stat.mtimeMs;
    const json = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { json, ageMs };
  } catch { return null; }
}

// Jornal serve como fallback/atalho; não deve expirar agressivamente para o dashboard operacional.
const MAX_FILE_AGE_MS = Math.max(
  1000,
  parseInt(process.env.CLUSTER_STATUS_FILE_MAX_AGE_MS || '60000', 10) || 60000
);

function shouldApplyNodeStatusJournal({ liveChild = false, ageMs = Number.POSITIVE_INFINITY } = {}) {
  const age = Number(ageMs);
  return Number.isFinite(age) && age >= 0 && age <= MAX_FILE_AGE_MS;
}

async function createCluster() {
  try { cellLifecycle.setCellsStopped(false); } catch {}
  const allPerfis = fileStore.loadPerfisJson() || [];
  const names = allPerfis.map(p => p.nome);
  const plan = planMemoryAndShards({ totalProfiles: names.length });
  let blocks = splitRoundRobinFair(names, plan.nodes);
  let aliveAtBoot = cellRegistry.listAlive();
  const bootStamp = cellLifecycle.currentStamp();
  let recycledThisBoot = false;
  if (cellLifecycle.consumeBootRecycle() || cellLifecycle.isStampStale()) {
    recycledThisBoot = true;
    try { cellLifecycle.stopAllCells({ reason: 'code_stamp_mismatch_listen' }); } catch {}
    aliveAtBoot = [];
  }
  if (!recycledThisBoot && aliveAtBoot.length > 0 && cellLifecycle.isStampStale()) {
    try {
      logger.warn('[CLUSTER] código novo no disco: reciclando células antigas (git pull / atualização)', {
        saved: cellLifecycle.savedStamp(),
        disk: bootStamp,
        alive: aliveAtBoot.length
      });
    } catch {}
    try { cellLifecycle.stopAllCells({ reason: 'code_stamp_mismatch' }); } catch {}
    recycledThisBoot = true;
    aliveAtBoot = [];
  }
  if (!recycledThisBoot && aliveAtBoot.length > 0 && cellLifecycle.isTopologyStale()) {
    try {
      logger.warn('[CLUSTER] topologia nova (divisor/RAM): reciclando células para o número certo', {
        alive: aliveAtBoot.length,
        want: plan.nodes,
        divisorGb: plan.serverConfig && plan.serverConfig.workerRamDivisorGb
      });
    } catch {}
    try { cellLifecycle.stopAllCells({ reason: 'topology_mismatch' }); } catch {}
    recycledThisBoot = true;
    aliveAtBoot = [];
  }
  if (!recycledThisBoot && aliveAtBoot.length > 0 && cellLifecycle.isLocaleStale()) {
    try {
      logger.warn('[CLUSTER] país novo (BR/US): reciclando células para o Chrome nascer no fuso certo (idioma continua pt-BR)', {
        saved: cellLifecycle.savedLocaleId(),
        want: cellLifecycle.wantedCountryId(),
        alive: aliveAtBoot.length
      });
    } catch {}
    try { cellLifecycle.stopAllCells({ reason: 'locale_mismatch' }); } catch {}
    recycledThisBoot = true;
    aliveAtBoot = [];
  }
  if (!recycledThisBoot && cellLifecycle.isStampStale() && cellLifecycle.listCellEntryPids().length > 0) {
    try {
      logger.warn('[CLUSTER] código novo e porta de célula ainda ocupada: mata o listener, não spawna em cima', {
        saved: cellLifecycle.savedStamp(),
        disk: bootStamp,
        listen: cellRegistry.collectListenPids(8)
      });
    } catch {}
    try { cellLifecycle.stopAllCells({ reason: 'code_stamp_mismatch_listen' }); } catch {}
    recycledThisBoot = true;
    aliveAtBoot = [];
  }
  try { cellRegistry.clearDead(); } catch {}
  if (aliveAtBoot.length > 0) aliveAtBoot = cellRegistry.listAlive();
  const adopting = !recycledThisBoot && !cellLifecycle.isStampStale() && !cellLifecycle.isLocaleStale() && aliveAtBoot.length > 0;
  if (adopting) {
    const maxIdx = Math.max(
      plan.nodes - 1,
      ...aliveAtBoot.map((r) => Math.max(0, Number(r.idx) || 0))
    );
    const fromReg = Array.from({ length: Math.max(plan.nodes, maxIdx + 1) }, () => []);
    for (const row of aliveAtBoot) {
      const i = Math.max(0, Number(row.idx) || 0);
      fromReg[i] = Array.isArray(row.shard) ? row.shard.slice() : [];
    }
    const used = new Set();
    for (const shard of fromReg) {
      for (const n of shard) used.add(n);
    }
    for (const n of names) {
      if (used.has(n)) continue;
      let best = 0;
      for (let i = 1; i < fromReg.length; i++) {
        if (fromReg[i].length < fromReg[best].length) best = i;
      }
      fromReg[best].push(n);
      used.add(n);
    }
    blocks = fromReg;
    try {
      logger.info('[CLUSTER][ADOPT_PLAN]', {
        alive: aliveAtBoot.length,
        nodes: blocks.length,
        sizes: blocks.map((s) => s.length)
      });
    } catch {}
  }

  logger.info('[CLUSTER][PLAN]', {
    totalMB: plan.totalMB,
    cushionMB: plan.cushionMB,
    usableMB: plan.usableMB,
    nodes: plan.nodes,
    hardwareNodes: plan.serverConfig.hardwareNodes,
    workerRamDivisorGb: plan.serverConfig.workerRamDivisorGb,
    nodeSegmentMB: plan.budgets.nodeSegmentMB,
    perNodeMax: plan.perNode.maxChromes,
    reservedForOverheadMB: plan.budgets.reservedForOverheadMB,
    remainingForChromesMB: plan.budgets.remainingForChromesMB,
    chromeAvgMB: plan.budgets.chromeAvgMB,
    totalProfiles: names.length,
    effectiveChromesCap: 'all'
  });

  const children = [];
  const route = {};
  let isShuttingDown = false;
  let standbySweep = null;
  let rebalanceTail = Promise.resolve();
  const bootHardwareNodes = Math.max(1, Number(plan.serverConfig && plan.serverConfig.hardwareNodes) || 1);
  const bootDivisorGb = Math.max(4, Number(plan.serverConfig && plan.serverConfig.workerRamDivisorGb) || 16);
  const silentConsole = resolveClusterSilentConsole();
  const workerStdio = workerStdioSlots(silentConsole);
  try {
    logger.info('[CLUSTER][SILENT_CONSOLE]', {
      silentConsole,
      stdio: workerStdio.join(','),
      ipcSlot: workerStdio[3]
    });
  } catch {}
  try {
    require('./indexLifecycle.js').append('silent_console_boot', {
      silentConsole,
      stdio: workerStdio,
      ipcSlot: workerStdio[3]
    });
  } catch {}

  // Rebuild route from a block array (idx->name list)
  function routeRebuildFromBlocks(blocksArr) {
    for (let i = 0; i < blocksArr.length; i++) {
      for (const n of (blocksArr[i] || [])) route[n] = i;
    }
  }

  // ================= BEGIN PATCH: perfisWatcher handle ====================
  let perfisWatcher = null;
  // ================= END PATCH: perfisWatcher handle ======================

  function cellReply(child, msgId, data) {
    if (!child || typeof child.netSend !== 'function') return;
    try { child.netSend({ replyTo: msgId, data }); } catch {}
  }

  function handleCellInbound(child, idx, msg) {
    if(msg?.type==='proxy:job'){
      const ownerPid=child.pid||child.helloPid;
      const owner=String(idx)+':'+String(ownerPid||'unknown');
      Promise.resolve().then(async()=>{
        const job=msg.job||{};
        if(msg.action==='enqueue'){
          if(route[job.nome]!==idx)throw Error('proxy_job_wrong_worker');
          return indexProxyCoordinator.enqueue(job,owner,{alive:()=>cellRegistry.pidAlive(ownerPid),ready:async ticket=>{
            const result=await sendTo(idx,'proxy_ready',{ticket},{timeoutMs:15000});return result?.ok===true&&result.ready===true;
          }});
        }
        try{return await indexProxyCoordinator.command(msg.ticket,owner,msg.action,msg.stage)}catch(error){
          if(error.message!=='proxy_job_not_found')throw error;
          if(msg.action==='status')return {ok:true,state:'index_restarted',snapshot:{healthy:false}};
          if(msg.action==='cancel'&&!msg.operationId)return {ok:true,state:'canceled'};
          if(!['close','reconcile','cancel'].includes(msg.action)||route[job.nome]!==idx)throw error;
          return require('./carrierV2/accountOperation').reconcileExisting({nome:job.nome,purpose:job.purpose,intent:job.intent,operationId:msg.operationId,release:msg.action!=='reconcile'});
        }
      }).then(result=>cellReply(child,msg.msgId,result)).catch(error=>cellReply(child,msg.msgId,{ok:false,error:String(error.message||error)}));
      return;
    }
    if (msg && msg.type === 'cell_hello') {
      child.helloPid = Number(msg.pid) || null;
      return;
    }
    if (msg && msg.replyTo && child.pending && child.pending.has(msg.replyTo)) {
      const { resolve } = child.pending.get(msg.replyTo);
      child.pending.delete(msg.replyTo);
      return resolve(msg.data);
    }
    if (msg && msg.type === 'standby-sweep-idle-hint') {
      try {
        if (standbySweep && typeof standbySweep.idleHint === 'function') standbySweep.idleHint();
      } catch {}
      return;
    }
    if (msg && msg.type === 'perfis:remove') {
      const nome = String((msg.payload && msg.payload.nome) || '').trim();
      const reason = String((msg.payload && msg.payload.reason) || 'worker_remove').slice(0, 180);
      const caller = String((msg.payload && msg.payload.caller) || `worker_${idx + 1}`).slice(0, 80);
      const r = fileStore.withPerfisFileLockUpdate((arr) => {
        return Array.isArray(arr) ? arr.filter(p => p && p.nome !== nome) : [];
      }, { caller, reason });
      return cellReply(child, msg.msgId, Object.assign({ ok: true, nome }, r));
    }
    if (msg && msg.type === 'perfis:upsert') {
      const perfil = (msg.payload && typeof msg.payload.perfil === 'object') ? msg.payload.perfil : null;
      const nome = String(perfil && perfil.nome || '').trim();
      const reason = String((msg.payload && msg.payload.reason) || 'worker_upsert').slice(0, 180);
      const caller = String((msg.payload && msg.payload.caller) || `worker_${idx + 1}`).slice(0, 80);
      if (!perfil || !nome) return cellReply(child, msg.msgId, { ok: false, error: 'invalid_perfil' });
      const r = fileStore.withPerfisFileLockUpdate((arr) => {
        const next = Array.isArray(arr) ? arr.slice() : [];
        const i = next.findIndex(p => p && p.nome === nome);
        if (i >= 0) next[i] = Object.assign({}, next[i], perfil);
        else next.push(Object.assign({}, perfil));
        return next;
      }, { caller, reason });
      return cellReply(child, msg.msgId, Object.assign({ ok: true, nome }, r));
    }
    if (msg && msg.type === 'perfis:patch') {
      const nome = String((msg.payload && msg.payload.nome) || '').trim();
      const patch = (msg.payload && typeof msg.payload.patch === 'object') ? msg.payload.patch : null;
      const reason = String((msg.payload && msg.payload.reason) || 'worker_patch').slice(0, 180);
      const caller = String((msg.payload && msg.payload.caller) || `worker_${idx + 1}`).slice(0, 80);
      if (!nome || !patch) return cellReply(child, msg.msgId, { ok: false, error: 'invalid_args' });
      const r = fileStore.withPerfisFileLockUpdate((arr) => {
        const next = Array.isArray(arr) ? arr.slice() : [];
        const i = next.findIndex(p => p && p.nome === nome);
        if (i >= 0) next[i] = Object.assign({}, next[i], patch);
        return next;
      }, { caller, reason });
      return cellReply(child, msg.msgId, Object.assign({ ok: true, nome }, r));
    }
    if (msg && msg.type === 'sup:reqOpen') {
      const { perfil } = msg;
      const r = supervisor.requestOpen(perfil, (msg && msg.opts) || {});
      return cellReply(child, msg.msgId, r);
    }
    if (msg && msg.type === 'sup:reqPermit') {
      const kind = msg && msg.kind ? String(msg.kind) : '';
      const perfil = msg && msg.perfil ? String(msg.perfil) : '';
      const opts = (msg && msg.opts && typeof msg.opts === 'object') ? msg.opts : {};
      const r = supervisor.requestPermit({ kind, perfil, operator: opts.operator || '', ttlMs: opts.ttlMs });
      return cellReply(child, msg.msgId, r);
    }
    if (msg && msg.type === 'sup:notifyOpened') {
      const { perfil, result } = msg;
      const r = supervisor.notifyOpened(perfil, result);
      return cellReply(child, msg.msgId, r);
    }
    if (msg && msg.type === 'sup:releasePermit') {
      const token = msg && msg.token ? String(msg.token) : '';
      const opts = (msg && msg.opts && typeof msg.opts === 'object') ? msg.opts : {};
      const r = supervisor.releasePermit({ token, result: opts.result || null });
      return cellReply(child, msg.msgId, r);
    }
    if (msg && msg.type === 'sup:getStatus') {
      const r = supervisor.getStatus();
      r.proxyCoordinator=indexProxyCoordinator.snapshot();
      return cellReply(child, msg.msgId, r);
    }
  }

  const cellConnectInFlight = new Map();
  const cellReconnectTimers = new Map();
  function bindCellSocket(child, idx, sock) {
    const current = children[idx] || child;
    const old = new Set([child.socket, current.socket]);
    const timer = cellReconnectTimers.get(idx);
    if (timer) { clearTimeout(timer); cellReconnectTimers.delete(idx); }
    child.socket = sock;
    current.socket = sock;
    sock.__ctCellPid = Number(child.pid) || null;
    try { sock.setNoDelay(true); } catch {}
    child.netSend = (obj) => writeJsonLine(sock, obj);
    current.netSend = child.netSend;
    attachLineParser(sock, (msg) => handleCellInbound(child, idx, msg));
    sock.on('close', () => {
      const owner = children[idx] || child;
      // Replacing an old socket must never reconnect it over its successor.
      if (owner.socket !== sock) return;
      owner.socket = null;
      if (child.socket === sock) child.socket = null;
      if (isShuttingDown || owner.deadHandled || cellReconnectTimers.has(idx)) return;
      if (cellRegistry.pidAlive(owner.pid)) {
        const retry = setTimeout(() => {
          cellReconnectTimers.delete(idx);
          const target = children[idx] || owner;
          if (!isShuttingDown && !target.deadHandled && !target.socket) connectCellSocket(target, idx).catch(() => {});
        }, 400);
        cellReconnectTimers.set(idx, retry);
      }
    });
    sock.on('error', () => {});
    for (const previous of old) try { if (previous && previous !== sock) previous.destroy(); } catch {}
  }

  function connectCellSocket(child, idx) {
    if (isShuttingDown) return Promise.resolve(false);
    const current = children[idx] || child;
    const sameProcess = child === current || !child.pid || !current.pid || Number(child.pid) === Number(current.pid);
    if (sameProcess && current.socket && !current.socket.destroyed && !current.socket.connecting) return Promise.resolve(true);
    if (cellConnectInFlight.has(idx)) return cellConnectInFlight.get(idx);
    const attempt = new Promise((resolve) => {
      const port = Number(child.port);
      const sock = net.connect({ host: '127.0.0.1', port });
      const fail = () => {
        try { sock.destroy(); } catch {}
        resolve(false);
      };
      sock.once('connect', () => {
        if (isShuttingDown) return fail();
        try { sock.setTimeout(0); } catch {}
        bindCellSocket(child, idx, sock);
        try {
          cellForensic.append('cell_maestro_socket', { idx: idx + 1, port, pid: child.pid, adopted: !!child.adopted });
        } catch {}
        resolve(true);
      });
      sock.once('error', fail);
      sock.setTimeout(4000, fail);
    });
    const pending = attempt.finally(() => { if (cellConnectInFlight.get(idx) === pending) cellConnectInFlight.delete(idx); });
    cellConnectInFlight.set(idx, pending);
    return pending;
  }

  function applyFreshCellTarget(target, fresh, idx) {
    if (!fresh) return;
    if (!target) {
      children[idx] = fresh;
      return;
    }
    target.proc = fresh.proc;
    target.pending = fresh.pending;
    target.pid = fresh.pid;
    target.port = fresh.port;
    target.socket = fresh.socket;
    target.netSend = fresh.netSend;
    target.adopted = !!fresh.adopted;
    target.deadHandled = false;
    target.shard = fresh.shard;
  }

  function scheduleRespawn(idx, reason, delayMs) {
    const why = String(reason || 'worker_drop');
    const waitMs = Math.max(0, Number(delayMs) || 2000);
    setTimeout(() => {
      if (isShuttingDown || cellLifecycle.isCellsStopped()) return;
      const target = children[idx];
      if (target && target.pid && cellRegistry.pidAlive(target.pid)) return;
      const shardNames = target && target.shard ? Array.from(target.shard) : (blocks[idx] || []);
      logger.info('[CLUSTER] respawnando worker', { idx: idx + 1, reason: why });
      spawnWorker(idx, shardNames).then((fresh) => {
        applyFreshCellTarget(target, fresh, idx);
      }).catch((e) => {
        logger.error('[CLUSTER] erro ao respawnar worker', {
          idx,
          reason: why,
          error: e && e.message || e
        }, e);
      });
    }, waitMs);
  }

  function onCellDeath(idx, { code, signal, pid, evidence } = {}) {
    const child = children[idx];
    if (!child || child.deadHandled) return;
    if (isShuttingDown || cellLifecycle.isCellsStopped()) {
      child.deadHandled = true;
      return;
    }
    if (pid && child.pid && Number(pid) !== Number(child.pid)) return;
    const dying = Number(pid || child.pid) || 0;
    const owner = cellRegistry.tcpListenPid(child.port);
    if (owner > 0 && (cellLifecycle.isProvenCellEntryPid(owner) || cellLifecycle.isLikelyCellListenPid(owner))) {
      try {
        cellForensic.append('cell_drop_ignored_listener_alive', {
          idx: idx + 1,
          dying,
          owner,
          port: child.port,
          code,
          signal
        });
      } catch {}
      child.pid = owner;
      child.proc = null;
      child.adopted = true;
      child.deadHandled = false;
      connectCellSocket(child, idx).catch(() => {});
      return;
    }
    const ownerLooksBlockedNotCell = owner > 0 &&
      !cellLifecycle.isProvenCellEntryPid(owner) &&
      !cellLifecycle.isLikelyCellListenPid(owner);
    if (ownerLooksBlockedNotCell) {
      try {
        cellForensic.append('cell_port_blocked_not_cell', {
          idx: idx + 1,
          dying,
          owner,
          port: child.port,
          code,
          signal
        });
      } catch {}
      child.pid = null;
      child.proc = null;
      try { if (child.socket) child.socket.destroy(); } catch {}
      child.socket = null;
      child.netSend = null;
    }
    child.deadHandled = true;
    logger.warn('[CLUSTER] worker dropado', {
      idx,
      code,
      signal,
      pid: pid || child.pid,
      blockedOwner: ownerLooksBlockedNotCell ? owner : null
    });
    try {
      require('./crashHammer.js').scheduleWorkerDrop({
        idx: idx + 1,
        code: code == null ? null : Number(code),
        signal: signal == null ? null : String(signal),
        workerPid: pid || (child && child.pid) || null,
        shard: child && child.shard ? child.shard.size : (blocks[idx] || []).length
      });
    } catch {}
    try {
      const dyingPid = pid || child.pid;
      let ev = evidence && typeof evidence === 'object' ? evidence : null;
      try {
        if (!ev) ev = require('./nativeCrashLog.js').deathEvidence({ idx1: idx + 1, pid: dyingPid });
      } catch {}
      const decoded = (() => {
        try { return require('./nativeCrashLog.js').decodeExitCode(code); } catch { return { hex: null, name: null }; }
      })();
      cellForensic.append('cell_drop', {
        idx: idx + 1,
        code,
        signal,
        pid: dyingPid,
        hex: decoded.hex,
        codeName: decoded.name,
        nativeLog: ev && ev.nativeLog || null,
        nativeTail: ev && ev.nativeTail || null,
        reportName: ev && ev.reportName || null,
        reportBytes: ev && ev.reportBytes || null,
        reportTrigger: ev && ev.reportTrigger || null,
        reportEvent: ev && ev.reportEvent || null,
        reportHeap: ev && ev.reportHeap || null
      });
    } catch {}
    try { require('./nativeCrashLog.js').writeReportsIndex(); } catch {}
    for (const [msgId, { resolve }] of (child.pending || new Map()).entries()) {
      try { resolve({ ok: false, error: 'worker_died' }); } catch {}
    }
    try { child.pending.clear(); } catch {}
    if (isShuttingDown || cellLifecycle.isCellsStopped()) return;
    try {
      const dyingShard = child && child.shard ? Array.from(child.shard) : (blocks[idx] || []);
      const reap = require('./orphanReaper.js').reapShard({
        names: dyingShard,
        shardIdx: idx,
        reason: ownerLooksBlockedNotCell ? 'worker_drop_port_blocked' : 'worker_drop'
      });
      try {
        require('./indexLifecycle.js').append('worker_drop_reap', {
          idx: idx + 1,
          code: code == null ? null : Number(code),
          signal: signal == null ? null : String(signal),
          shard: dyingShard.length,
          killed: reap && reap.killed != null ? reap.killed : null,
          blockedOwner: ownerLooksBlockedNotCell ? owner : null
        });
      } catch {}
    } catch (e) {
      try { logger.warn('[CLUSTER] orphan reap falhou (best-effort)', { idx, error: e && e.message || e }); } catch {}
    }
    scheduleRespawn(idx, ownerLooksBlockedNotCell ? 'port_blocked_not_cell' : 'worker_drop', 2000);
  }

  function forceKillCellPid(pid) {
    const n = Math.floor(Number(pid) || 0);
    if (!(n > 0)) return;
    try { process.kill(n, 'SIGTERM'); } catch {}
    try {
      spawnSync('taskkill.exe', ['/F', '/PID', String(n)], {
        windowsHide: true,
        timeout: 4000,
        stdio: ['ignore', 'ignore', 'ignore']
      });
    } catch {}
    try { cellRegistry.invalidateListenCache(); } catch {}
  }

  function reapSlotChrome(idx, shardNames, reason) {
    try {
      return require('./orphanReaper.js').reapShard({
        names: Array.isArray(shardNames) ? shardNames : [],
        shardIdx: idx,
        reason: String(reason || 'cell_replace')
      });
    } catch (e) {
      try { logger.warn('[CLUSTER] reap slot falhou (best-effort)', { idx: idx + 1, error: (e && e.message) || e }); } catch {}
      return null;
    }
  }

  const spawnGate = new Map();

  function waitMs(ms) {
    return new Promise((r) => setTimeout(r, Math.max(0, Number(ms) || 0)));
  }

  async function waitPortFree(port, timeoutMs) {
    const started = Date.now();
    const limit = Math.max(200, Number(timeoutMs) || 8000);
    while ((Date.now() - started) < limit) {
      if (!(cellRegistry.tcpListenPid(port) > 0)) return true;
      await waitMs(150);
    }
    return !(cellRegistry.tcpListenPid(port) > 0);
  }

  async function connectRetry(child, idx, timeoutMs) {
    const started = Date.now();
    const limit = Math.max(200, Number(timeoutMs) || 8000);
    while ((Date.now() - started) < limit) {
      if (await connectCellSocket(child, idx)) return true;
      await waitMs(150);
    }
    return false;
  }

  async function adoptIfListening(child, idx, reason) {
    const owner = cellRegistry.tcpListenPid(child.port);
    if (!(owner > 4) || owner === process.pid) return false;
    if (!cellLifecycle.isProvenCellEntryPid(owner) && !cellLifecycle.isLikelyCellListenPid(owner)) return false;
    child.helloPid = null;
    child.pid = owner;
    child.proc = null;
    child.adopted = true;
    const connected = await connectRetry(child, idx, 8000);
    if (!connected) {
      child.adopted = false;
      if (Number(child.pid) === Number(owner)) child.pid = null;
      return false;
    }
    if (!cellLifecycle.isProvenCellEntryPid(owner)) {
      const helloUntil = Date.now() + 1500;
      while (Date.now() < helloUntil && !child.helloPid) await waitMs(50);
      if (!child.helloPid) {
        child.helloPid = owner;
        try {
          logger.warn('[CLUSTER][ADOPT] socket conectou sem hello; aceitando owner vivo do port', {
            idx: idx + 1,
            pid: owner,
            port: child.port,
            reason: String(reason || 'port_live')
          });
          cellForensic.append('cell_adopt_no_hello', {
            idx: idx + 1,
            pid: owner,
            port: child.port,
            reason: String(reason || 'port_live')
          });
        } catch {}
      }
    }
    if (child.helloPid) child.pid = Number(child.helloPid) || child.pid;
    try {
      logger.info('[CLUSTER][ADOPT]', {
        worker: idx + 1,
        pid: child.pid,
        port: child.port,
        shardSize: child.shard.size,
        reason: String(reason || 'port_live')
      });
      cellForensic.append('cell_adopt', {
        idx: idx + 1,
        pid: child.pid,
        port: child.port,
        shard: child.shard.size,
        reason: String(reason || 'port_live')
      });
    } catch {}
    try {
      cellRegistry.upsertCell({
        idx,
        pid: child.pid,
        port: child.port,
        shard: Array.from(child.shard),
        statusFile: 'status_node_' + (idx + 1) + '.json'
      });
    } catch {}
    return true;
  }

  function spawnDetachedCell(idx, shardNames, env) {
    const execPath = process.env.npm_node_execpath || process.env.NODE || process.execPath;
    const entry = path.join(__dirname, 'cellEntry.js');
    let errFd = null;
    let stdio = 'ignore';
    try {
      const opened = require('./nativeCrashLog.js').openCellNativeFd(idx + 1);
      errFd = opened && opened.fd != null ? opened.fd : null;
      if (errFd != null) stdio = ['ignore', 'ignore', errFd];
    } catch {}
    const proc = spawn(execPath, v8HeapGuard.spawnArgs([entry]), {
      cwd: path.join(__dirname, '..'),
      env,
      detached: true,
      windowsHide: true,
      stdio
    });
    if (errFd != null) {
      try { fs.closeSync(errFd); } catch {}
    }
    try { proc.unref(); } catch {}
    spawnGate.set(idx, { pid: proc.pid, confirmed: false });
    proc.on('error', (err) => {
      try { logger.error('[WORKER] erro no spawn da célula', { idx: idx + 1, error: err && err.message || err }, err); } catch {}
    });
    proc.on('exit', (code, signal) => {
      const gate = spawnGate.get(idx);
      if (gate && Number(gate.pid) === Number(proc.pid) && !gate.confirmed) {
        try {
          const decoded = (() => {
            try { return require('./nativeCrashLog.js').decodeExitCode(code); } catch { return { hex: null, name: null }; }
          })();
          cellForensic.append('cell_spawn_exit_unconfirmed', {
            idx: idx + 1,
            pid: proc.pid,
            code,
            signal,
            hex: decoded.hex,
            codeName: decoded.name
          });
        } catch {}
        return;
      }
      let ev = null;
      try { ev = require('./nativeCrashLog.js').deathEvidence({ idx1: idx + 1, pid: proc.pid }); } catch {}
      onCellDeath(idx, { code, signal, pid: proc.pid, evidence: ev });
    });
    return proc;
  }

  function confirmSpawn(idx, pid) {
    const gate = spawnGate.get(idx);
    if (gate && Number(gate.pid) === Number(pid)) gate.confirmed = true;
  }

  async function spawnWorker(idx, shardNames, opts) {
    if (cellLifecycle.isCellsStopped() && !(opts && opts.resume === true)) {
      return {
        id: idx,
        proc: null,
        pending: new Map(),
        shard: new Set(Array.isArray(shardNames) ? shardNames : []),
        pid: null,
        port: cellRegistry.portForIdx(idx),
        socket: null,
        netSend: null,
        adopted: false,
        deadHandled: true
      };
    }
    shardNames.forEach(n => (route[n] = idx));
    const env = { ...process.env };
    env.IS_WORKER_CHILD = '1';
    env.CONVENIENTE_CELL = '1';
    env.WORKER_SHARD_INDEX = String(idx);
    env.SHARD_PROFILES = JSON.stringify(shardNames);
    env.STATUS_FILE_NAME = `status_node_${idx + 1}.json`;
    env.CELL_CMD_PORT = String(cellRegistry.portForIdx(idx));
    env.VIRTUS_DELTA_CITY_COLLECTOR_USER_DATA_DIR = path.join(
      __dirname,
      '..',
      'dados',
      'city-collector-shards',
      `w${idx + 1}`
    );
    const motorExe = chromeMotores.findMasterChromeExe();
    if (!motorExe || !fs.existsSync(motorExe)) {
      throw new Error('CHROME_OFFICIAL_MISSING: Chrome do Windows nao encontrado para o worker ' + (idx + 1));
    }
    env.CHROME_PATH = motorExe;
    env.CHROME_MOTOR_EXE = motorExe;
    if (silentConsole && String(env.CONVENIENTE_SILENT_CONSOLE || '').trim() !== '0') {
      env.CONVENIENTE_SILENT_CONSOLE = '1';
      if (!env.FB_LOG_LEVEL) env.FB_LOG_LEVEL = 'silent';
    }

    const pending = new Map();
    const child = {
      id: idx,
      proc: null,
      pending,
      shard: new Set(shardNames),
      pid: null,
      port: cellRegistry.portForIdx(idx),
      socket: null,
      netSend: null,
      adopted: false,
      deadHandled: false
    };

    const replace = !!(opts && opts.replace);
    const aliveRow = (cellRegistry.listAlive() || []).find((r) => Number(r.idx) === idx);
    if (aliveRow && Array.isArray(aliveRow.shard) && aliveRow.shard.length) {
      child.shard = new Set(aliveRow.shard);
      child.shard.forEach((n) => { route[n] = idx; });
    }

    if (!replace && !recycledThisBoot && !cellLifecycle.isStampStale() && !cellLifecycle.isLocaleStale()) {
      if (await adoptIfListening(child, idx, 'port_live')) return child;
      if (aliveRow && cellRegistry.pidAlive(aliveRow.pid)) {
        const liveOwner = cellRegistry.tcpListenPid(child.port);
        const livePortCell = liveOwner > 0 && (
          cellLifecycle.isProvenCellEntryPid(liveOwner) ||
          cellLifecycle.isLikelyCellListenPid(liveOwner)
        );
        if (livePortCell) {
          child.pid = liveOwner;
          child.proc = null;
          child.adopted = false;
          child.deadHandled = false;
          try {
            logger.warn('[CLUSTER] adopt inconclusivo, mas a porta da célula segue viva; preservando Chrome', {
              idx: idx + 1,
              pid: liveOwner,
              port: child.port
            });
            cellForensic.append('cell_adopt_pending_port_live', {
              idx: idx + 1,
              pid: liveOwner,
              port: child.port
            });
          } catch {}
          setTimeout(() => {
            if (isShuttingDown || cellLifecycle.isCellsStopped()) return;
            connectCellSocket(child, idx).catch(() => {});
          }, 400);
          return child;
        }
        logger.warn('[CLUSTER] célula surda: pid vivo sem porta — recicla o slot', {
          idx: idx + 1,
          pid: aliveRow.pid,
          port: child.port
        });
        try { cellForensic.append('cell_adopt_fail', { idx: idx + 1, pid: aliveRow.pid, port: child.port }); } catch {}
        forceKillCellPid(aliveRow.pid);
        const waitDeadUntil = Date.now() + 4000;
        while (Date.now() < waitDeadUntil && cellRegistry.pidAlive(aliveRow.pid)) {
          await waitMs(150);
        }
        reapSlotChrome(idx, shardNames, 'cell_adopt_fail');
        try { cellRegistry.clearDead(); } catch {}
        await waitPortFree(child.port, 4000);
      }
    } else {
      const owner = cellRegistry.tcpListenPid(child.port);
      if (owner > 0) forceKillCellPid(owner);
      if (aliveRow && cellRegistry.pidAlive(aliveRow.pid)) forceKillCellPid(aliveRow.pid);
      if (!recycledThisBoot) reapSlotChrome(idx, shardNames, 'cell_stamp_replace');
      if (!recycledThisBoot) await waitMs(200);
    }

    child.adopted = false;
    child.shard = new Set(shardNames);
    child.shard.forEach((n) => { route[n] = idx; });
    child.port = cellRegistry.portForIdx(idx);

    if (cellRegistry.tcpListenPid(child.port) > 0) {
      if (!replace && await adoptIfListening(child, idx, 'busy_before_spawn')) return child;
      if (replace) {
        const busy = cellRegistry.tcpListenPid(child.port);
        if (busy > 0) forceKillCellPid(busy);
        await waitMs(400);
      } else {
        logger.warn('[CLUSTER] porta ocupada e adopt falhou — espera liberar e tenta nascer', {
          idx: idx + 1,
          port: child.port
        });
        await waitPortFree(child.port, 4000);
        if (await adoptIfListening(child, idx, 'busy_after_wait')) return child;
      }
    }

    const occupant = cellRegistry.tcpListenPid(child.port);
    if (occupant > 4 && occupant !== process.pid) {
      forceKillCellPid(occupant);
      await waitMs(300);
    }
    if (cellRegistry.tcpListenPid(child.port) > 0) {
      const still = cellRegistry.tcpListenPid(child.port);
      const leftoverCell = cellLifecycle.isProvenCellEntryPid(still) || cellLifecycle.isLikelyCellListenPid(still);
      if (leftoverCell) {
        forceKillCellPid(still);
        await waitPortFree(child.port, 4000);
      } else {
        const taken = children.map((c) => c && c.port).filter(Boolean);
        taken.push(child.port);
        const alt = cellRegistry.findFreePort({ exclude: taken, maxSlots: 32 });
        if (alt > 0 && alt !== child.port) {
          try {
            cellForensic.append('cell_port_relocated', {
              idx: idx + 1,
              from: child.port,
              to: alt,
              blockedPid: still
            });
          } catch {}
          child.port = alt;
          env.CELL_CMD_PORT = String(alt);
        }
      }
    }

    try {
      logger.info('[CLUSTER][SPAWN]', {
        worker: idx + 1,
        shardSize: Array.isArray(shardNames) ? shardNames.length : 0,
        cityCollectorUserDataDir: env.VIRTUS_DELTA_CITY_COLLECTOR_USER_DATA_DIR,
        chromeMotor: motorExe,
        silentConsole,
        cellPort: env.CELL_CMD_PORT,
        detached: true
      });
    } catch {}

    const proc = spawnDetachedCell(idx, shardNames, env);
    child.proc = proc;
    child.pid = proc.pid || null;
    const connected = await (async () => {
      const started = Date.now();
      while ((Date.now() - started) < 8000) {
        if (proc.exitCode != null || proc.signalCode) return false;
        const owner = cellRegistry.tcpListenPid(child.port);
        if (owner > 0 && Number(owner) !== Number(proc.pid)) {
          if ((Date.now() - started) > 1500) {
            if (!replace && await adoptIfListening(child, idx, 'spawn_other_owner')) return true;
            return false;
          }
          await waitMs(80);
          continue;
        }
        if (owner > 0 && await connectCellSocket(child, idx)) return true;
        if (!owner && (Date.now() - started) > 400 && await connectCellSocket(child, idx)) return true;
        await waitMs(80);
      }
      return false;
    })();
    if (!connected) {
      if (!replace && await adoptIfListening(child, idx, 'spawn_died_port_live')) return child;
      logger.error('[CLUSTER] célula não escutou; o index não morre por isso', {
        idx: idx + 1,
        port: child.port,
        pid: proc && proc.pid
      });
      try { cellForensic.append('cell_listen_timeout', { idx: idx + 1, port: child.port, pid: proc && proc.pid }); } catch {}
      child.proc = null;
      child.pid = null;
      child.adopted = false;
      scheduleRespawn(idx, 'listen_timeout_retry', 2000);
      return child;
    }
    if (cellLifecycle.isCellsStopped() && !(opts && opts.resume === true)) {
      try { cellLifecycle.forceKillPid(child.pid || (proc && proc.pid)); } catch {}
      try { cellForensic.append('cell_spawn_aborted_stopped', { idx: idx + 1, pid: child.pid, port: child.port }); } catch {}
      child.proc = null;
      child.pid = null;
      child.socket = null;
      child.netSend = null;
      child.deadHandled = true;
      return child;
    }
    confirmSpawn(idx, proc.pid);
    try {
      cellRegistry.upsertCell({
        idx,
        pid: child.pid,
        port: child.port,
        shard: shardNames,
        statusFile: env.STATUS_FILE_NAME
      });
      cellForensic.append('cell_spawn', { idx: idx + 1, pid: child.pid, port: child.port, shard: shardNames.length });
    } catch {}
    return child;
  }

  const motorCapacity = Math.max(1, Number(plan.serverConfig && plan.serverConfig.hardwareNodes) || blocks.length);
  chromeMotores.ensureWorkers(motorCapacity, { purge: false });
  try { cellRegistry.setMaestroPid(process.pid); } catch {}
  if (recycledThisBoot) {
    try { cellRegistry.clearDead(); } catch {}
  }

  const bootStarted = Date.now();
  const spawned = await Promise.all(blocks.map(async (shardNames, idx) => {
    const names = shardNames || [];
    try {
      const child = await spawnWorker(idx, names, { replace: recycledThisBoot });
      logger.info('[CLUSTER] Worker iniciado', {
        idx: idx + 1,
        perfis: child.shard ? child.shard.size : names.length,
        pid: child.pid,
        port: child.port,
        adopted: !!child.adopted
      });
      return child;
    } catch (e) {
      logger.error('[CLUSTER] worker não subiu; segue os outros', {
        idx: idx + 1,
        error: (e && e.message) || e
      });
      try { cellForensic.append('cell_spawn_fail', { idx: idx + 1, error: String((e && e.message) || e).slice(0, 180) }); } catch {}
      return {
        id: idx,
        proc: null,
        pending: new Map(),
        shard: new Set(names),
        pid: null,
        port: cellRegistry.portForIdx(idx),
        socket: null,
        netSend: null,
        adopted: false,
        deadHandled: false
      };
    }
  }));
  for (const child of spawned) children.push(child);
  try {
    const keep = children.map((c) => c && c.pid).filter(Boolean);
    const reap = cellLifecycle.reapForeignCellEntries(keep);
    if (reap && reap.killed) {
      logger.warn('[CLUSTER] células zumbi fora do plano removidas', {
        killed: reap.killed,
        keep: keep.length,
        want: children.length
      });
    }
  } catch {}
  try {
    logger.info('[CLUSTER][BOOT_MS]', {
      ms: Date.now() - bootStarted,
      nodes: children.length,
      adopted: children.filter((c) => c && c.adopted).length,
      recycled: recycledThisBoot
    });
  } catch {}
  try { cellLifecycle.setStamp(bootStamp); } catch {}
  try {
    cellLifecycle.setTopology({
      divisorGb: plan.serverConfig && plan.serverConfig.workerRamDivisorGb,
      hardwareNodes: plan.serverConfig && plan.serverConfig.hardwareNodes,
      nodes: children.length
    });
  } catch {}
  try { cellLifecycle.setLocale({ countryId: cellLifecycle.wantedCountryId() }); } catch {}

  try {
    const watch = setInterval(() => {
      if (isShuttingDown || cellLifecycle.isCellsStopped()) return;
      for (let i = 0; i < children.length; i++) {
        const c = children[i];
        if (!c || c.deadHandled) continue;
        // The already verified process still owns this connected socket.
        // netstat + WMIC/CIM on every healthy tick can stall chair heartbeats.
        if (cellChannelAlive(c)) { c._goneAt = 0; continue; }
        const owner = cellRegistry.tcpListenPid(c.port);
        if (owner > 0 && (cellLifecycle.isProvenCellEntryPid(owner) || cellLifecycle.isLikelyCellListenPid(owner))) {
          if (Number(c.pid) !== owner) {
            c.pid = owner;
            c.adopted = true;
            c.proc = null;
          }
          if (!c.socket) connectCellSocket(c, i).catch(() => {});
          continue;
        }
        if (c.pid && !cellRegistry.pidAlive(c.pid)) {
          if (c.proc) {
            if (!c._goneAt) c._goneAt = Date.now();
            if ((Date.now() - Number(c._goneAt || 0)) < 1500) continue;
          }
          let ev = null;
          try { ev = require('./nativeCrashLog.js').deathEvidence({ idx1: i + 1, pid: c.pid }); } catch {}
          onCellDeath(i, { code: null, signal: 'pid_gone', pid: c.pid, evidence: ev });
        } else if (c._goneAt) {
          c._goneAt = 0;
        }
      }
    }, 2500);
    if (watch && typeof watch.unref === 'function') watch.unref();
  } catch {}

  logger.info('[CLUSTER][ROUTE]', {
    totalPerfis: names.length,
    nodes: blocks.length,
    assigned: Object.keys(route).length
  });

  try {
    const diskcleanOff = chromeMemorySweep.prodDiskCleanDisabled() || chromeMemorySweep.envDisabled();
    standbySweep = chromeMemorySweep.attachHostCoordinator({
      sendToAll: (type, payload, timeoutMs) => Promise.all(
        children.map((_, i) => sendTo(i, type, payload || {}, { timeoutMs: timeoutMs || 8000 }))
      ),
      shardCount: () => children.length,
      disabled: diskcleanOff
    });
    logger.info('[CLUSTER][STANDBY-SWEEP] diskclean_disabled', {
      disabled: diskcleanOff,
      reason: 'diskclean_off_keep_porteiro',
      minMs: chromeMemorySweep.MIN_INTERVAL_MS,
      timeoutMs: chromeMemorySweep.TIMEOUT_MS,
      settleMs: chromeMemorySweep.SETTLE_MS
    });
    try {
      require("./indexLifecycle").append("standby_sweep_on", {
        disabled: diskcleanOff,
        reason: 'diskclean_off_keep_porteiro',
        minMs: chromeMemorySweep.MIN_INTERVAL_MS,
        timeoutMs: chromeMemorySweep.TIMEOUT_MS,
        settleMs: chromeMemorySweep.SETTLE_MS
      });
    } catch {}
  } catch (e) {
    standbySweep = null;
    try { logger.warn('[CLUSTER][STANDBY-SWEEP] coordinator off', { error: e && e.message || e }); } catch {}
    try {
      require("./indexLifecycle").append("standby_sweep_off", {
        error: String((e && e.message) || e || "fail").slice(0, 180)
      });
    } catch {}
  }

  function findChildByPerfil(nome) {
    const i = route[nome];
    if (typeof i === 'number') return i;
    throw new Error('profile_not_assigned_to_any_worker:' + nome);
  }

  const STATUS_TIMEOUT_MS = parseInt(process.env.CLUSTER_STATUS_TIMEOUT_MS || '25000', 10);
  // RPC de jornal stale: clone RAM. Não pode competir com o abort 8s do browser.
  const STATUS_RPC_STALE_MS = Math.max(1000, parseInt(process.env.CLUSTER_STATUS_RPC_STALE_MS || '3000', 10) || 3000);
  // Enquanto o journal estiver razoavelmente fresco, não force RPC extra só para repintar o HUD.
  const HUD_REFRESH_AGE_MS = Math.max(0, parseInt(process.env.CLUSTER_STATUS_HUD_REFRESH_MS || '60000', 10) || 0);
  // Cache curto, porém não agressivo o bastante para disparar agregação sem parar.
  const STATUS_CACHE_MS = Math.max(0, parseInt(process.env.CLUSTER_STATUS_CACHE_MS || '4500', 10) || 4500);
  let statusAggCache = { at: 0, value: null };
  let statusAggInflight = null;
  // nome -> índice da célula cujo RPC viu o Chrome vivo. Só comandos do operador usam isto.
  const liveChromeNode = new Map();
  // Prova recente, só de RPC. Diário não autoriza renomear nem excluir.
  const hudProof = new Map();

  async function sendTo(idx, type, payload, { timeoutMs = 20000 } = {}) {
    const child = children[idx];
    if (!child) return { ok: false, error: 'child_not_found' };
    const msgId = newMsgId();
    const p = new Promise((resolve) => {
      child.pending.set(msgId, { resolve });
      try {
        if (typeof child.netSend === 'function') {
          if (!child.netSend({ type, payload, msgId })) throw new Error('send_failed');
        } else {
          throw new Error('cell_socket_missing');
        }
      } catch (e) {
        child.pending.delete(msgId);
        resolve({ ok: false, error: e && e.message ? e.message : 'send_failed' });
      }
      setTimeout(() => {
        if (child.pending.has(msgId)) {
          child.pending.delete(msgId);
          resolve({ ok: false, error: 'timeout' });
        }
      }, timeoutMs);
    });
    return p;
  }

  // -------- HOT REBALANCE/HOT WATCHING ---------

  function shardKey(names) {
    return (Array.isArray(names) ? names : [])
      .map((n) => String(n || '').trim())
      .filter(Boolean)
      .sort((a, b) => a.localeCompare(b, 'pt-BR', { sensitivity: 'base' }))
      .join('\n');
  }

  // Só manda set-shard onde a lista mudou. Worker novo já nasce com SHARD_PROFILES.
  async function applyShardsToWorkers(blocksArr, reason = 'rebalance') {
    logger.info('[CLUSTER][REB] applyShardsToWorkers', { reason, nodes: blocksArr.length, children: children.length });
    const tasks = [];
    for (let i = 0; i < children.length; i++) {
      const shardNames = Array.isArray(blocksArr[i]) ? blocksArr[i] : [];
      const prevNames = Array.from((children[i] && children[i].shard) ? children[i].shard : []);
      if (shardKey(prevNames) === shardKey(shardNames)) continue;
      tasks.push(
        sendTo(i, 'set-shard', { names: shardNames }, { timeoutMs: 20000 }).then((ack) => {
          if (!ack || ack.ok !== true) throw new Error('shard_assignment_unconfirmed:' + String(ack && ack.error || 'missing_ack'));
          children[i].shard = new Set(shardNames);
          try {
            cellRegistry.upsertCell({
              idx: i,
              pid: children[i] && children[i].pid,
              port: children[i] && children[i].port,
              shard: shardNames
            });
          } catch {}
        })
      );
    }
    if (tasks.length) await Promise.all(tasks);
    for (const k of Object.keys(route)) delete route[k];
    routeRebuildFromBlocks(blocksArr);
  }

  async function sendWithShardRepair(idx, type, payload, opts) {
    const result = await sendTo(idx, type, payload, opts);
    // wrong_shard is returned before Chrome launch; never replay timeouts or business actions.
    if (type !== 'activate' || result?.error !== 'wrong_shard') return result;
    const names = Array.from(children[idx]?.shard || []);
    if (!names.includes(payload.nome)) return { ok: false, error: 'profile_not_assigned' };
    const ack = await sendTo(idx, 'set-shard', { names }, { timeoutMs: 20000 });
    if (ack?.ok !== true) return { ok: false, error: 'shard_assignment_unconfirmed:' + String(ack?.error || 'missing_ack') };
    return sendTo(idx, type, payload, opts);
  }

  async function rebalanceOnce(reason = 'watcher') {
    if (isShuttingDown || cellLifecycle.isCellsStopped()) return { ok: false, error: 'shutting_down' };
    const perfis = fileStore.loadPerfisJson() || [];
    const namesNow = perfis.map((p) => p && p.nome).filter(Boolean);
    const livePlan = planMemoryAndShards({ totalProfiles: namesNow.length });
    const desiredNodes = calcLiveDesiredWorkerNodes({
      totalMB: livePlan.totalMB,
      divisorGb: livePlan.serverConfig && livePlan.serverConfig.workerRamDivisorGb,
      totalProfiles: namesNow.length
    });
    const currentShards = children.map((ch) => Array.from((ch && ch.shard) ? ch.shard : []));
    const growPlan = planStickyGrow({
      currentShards,
      namesNow,
      desiredNodes
    });

    if (growPlan.newWorkerIndexes && growPlan.newWorkerIndexes.length) {
      const motorCapacity = Math.max(
        1,
        Number(livePlan.serverConfig && livePlan.serverConfig.hardwareNodes) || desiredNodes
      );
      chromeMotores.ensureWorkers(motorCapacity, { purge: false });
    }
    for (const idx of growPlan.newWorkerIndexes) {
      const shardNames = growPlan.nextShards[idx] || [];
      const child = await spawnWorker(idx, shardNames);
      children.push(child);
      logger.info('[CLUSTER] Worker nascido ao vivo', {
        reason: String(reason || ''),
        idx: idx + 1,
        perfis: shardNames.length,
        names: shardNames.slice(0, 8),
        desiredNodes,
        liveHardwareNodes: livePlan.serverConfig.hardwareNodes,
        liveDivisorGb: livePlan.serverConfig.workerRamDivisorGb,
        bootHardwareNodes,
        bootDivisorGb
      });
    }

    try {
      plan.nodes = children.length;
      if (plan.serverConfig) {
        plan.serverConfig.hardwareNodes = livePlan.serverConfig.hardwareNodes;
        plan.serverConfig.workerRamDivisorGb = livePlan.serverConfig.workerRamDivisorGb;
      }
    } catch {}

    await applyShardsToWorkers(growPlan.nextShards, String(reason || 'rebalance') + ':sticky_grow');
    logger.info('[CLUSTER][REB] sticky_grow', {
      reason: String(reason || ''),
      added: growPlan.added.length,
      grew: growPlan.grew,
      nodes: children.length,
      desiredNodes,
      liveHardwareNodes: livePlan.serverConfig.hardwareNodes,
      liveDivisorGb: livePlan.serverConfig.workerRamDivisorGb,
      bootHardwareNodes,
      bootDivisorGb
    });
    return {
      ok: true,
      added: growPlan.added,
      grew: growPlan.grew,
      nodes: children.length,
      desiredNodes,
      liveHardwareNodes: livePlan.serverConfig.hardwareNodes,
      liveDivisorGb: livePlan.serverConfig.workerRamDivisorGb,
      bootHardwareNodes,
      bootDivisorGb
    };
  }

  function rebalance(reason = 'watcher') {
    const run = rebalanceTail.then(
      () => rebalanceOnce(reason),
      () => rebalanceOnce(reason)
    );
    rebalanceTail = run.then(() => {}, () => {});
    return run;
  }

  // Fallback para caso especial: novo perfil não roteado ainda
  async function ensureAssigned(nome, reason = 'on_demand') {
    const exists = (fileStore.loadPerfisJson() || []).some(p => p.nome === nome);
    if (!exists) return false;
    try {
      findChildByPerfil(nome);
      return true;
    } catch {
      await rebalance(reason + ': ' + nome);
      try { findChildByPerfil(nome); return true; }
      catch { return false; }
    }
  }

  async function sendWorkerCommand(type, payload = {}, opts = {}) {
    const nomeCampo = payload && (payload.nome || (type === 'anuncio-coleta-task' ? payload.conta : ''));
    const nome = nomeCampo ? String(nomeCampo).trim() : '';
    // Comandos globais (não dependem de perfil atribuído).
    // Em modo cluster, comandos sem "nome" caem no roteamento por perfil e geram profile_not_assigned.
    if (!nome) {
      if (type === 'robe-v2-warmup') {
        // Determinístico: apenas o node 1 gera o bloco/fila global (há lock em disco; evita duplicação).
        return sendTo(0, type, payload, opts);
      }
      if (type === 'ua-presets-realign') {
        const timeoutMs = Math.max(Number(opts && opts.timeoutMs || 0) || 0, 180000);
        const sendOpts = Object.assign({}, opts || {}, { timeoutMs });
        const results = await Promise.all(children.map((_, i) => sendTo(i, type, payload, sendOpts)));
        const allOk = results.every(r => r && r.ok !== false);
        const merged = {
          ok: allOk,
          scanned: 0,
          changed: 0,
          skipped: 0,
          failed: 0,
          persist: !(payload && payload.dryRun === true),
          changes: [],
          failures: [],
          results
        };
        for (const r of results) {
          if (!r) continue;
          merged.scanned += Number(r.scanned || 0) || 0;
          merged.changed += Number(r.changed || 0) || 0;
          merged.skipped += Number(r.skipped || 0) || 0;
          merged.failed += Number(r.failed || 0) || 0;
          if (Array.isArray(r.changes)) merged.changes.push(...r.changes);
          if (Array.isArray(r.failures)) merged.failures.push(...r.failures);
        }
        if (!allOk) merged.error = 'partial_fail';
        return merged;
      }
      if (type === 'apply-country') {
        const results = await Promise.all(children.map((_, i) => sendTo(i, type, payload, opts)));
        const allOk = results.every((r) => r && r.ok !== false);
        const merged = {
          ok: allOk,
          country: null,
          timezone: null,
          navigatorLanguage: null,
          browsers: 0,
          pages: 0,
          failed: 0,
          results
        };
        for (const r of results) {
          if (!r) continue;
          if (!merged.country && r.country) merged.country = r.country;
          if (!merged.timezone && r.timezone) merged.timezone = r.timezone;
          if (!merged.navigatorLanguage && r.navigatorLanguage) merged.navigatorLanguage = r.navigatorLanguage;
          merged.browsers += Number(r.browsers || 0) || 0;
          merged.pages += Number(r.pages || 0) || 0;
          merged.failed += Number(r.failed || 0) || 0;
        }
        if (!allOk) merged.error = 'partial_fail';
        return merged;
      }
      if (type === 'robe-replan-all' || type === 'renew-replan-all') {
        // Broadcast: cada node pode limpar caches/planos; retorno agregado.
        const results = await Promise.all(children.map((_, i) => sendTo(i, type, payload, opts)));
        const allOk = results.every(r => r && r.ok !== false);
        if (allOk) {
          const pick = results.find(r => r && r.ok === true) || { ok: true };
          return pick;
        }
        return { ok: false, error: 'partial_fail', results };
      }
      if (type === 'network-rotation-pause-runtime' || type === 'network-rotation-resume-runtime') {
        const results = await Promise.all(children.map((_, i) => sendTo(i, type, payload, opts)));
        const allOk = results.every(r => r && r.ok !== false);
        const merged = {
          ok: allOk,
          results,
          pausedNames: [],
          resumedNames: [],
          failed: [],
          skipped: []
        };
        for (const r of results) {
          if (r && Array.isArray(r.pausedNames)) merged.pausedNames.push(...r.pausedNames);
          if (r && Array.isArray(r.resumedNames)) merged.resumedNames.push(...r.resumedNames);
          if (r && Array.isArray(r.failed)) merged.failed.push(...r.failed);
          if (r && Array.isArray(r.skipped)) merged.skipped.push(...r.skipped);
        }
        merged.pausedNames = Array.from(new Set(merged.pausedNames.filter(Boolean)));
        merged.resumedNames = Array.from(new Set(merged.resumedNames.filter(Boolean)));
        return merged;
      }
      if (type === 'renew-listings-shard') {
        return {
          ok: false,
          error: 'renew_listings_shard_removed',
          message: 'Renovação desacoplada do fechar/abrir. Use marketplaceRenew + pós-publish Robe.',
          total: 0,
          renewedOk: 0,
          renewedFail: 0,
          renewedNone: 0,
          skipped: 0,
          results: []
        };
      }
    }
    if (type === 'get-status' && !nome) {
      const proveHud = !!(opts && opts.proveHud === true);
      const bypass = proveHud || !!(opts && (opts.bypassStatusCache === true || opts.fresh === true));
      const nowTs = Date.now();
      if (!proveHud && !bypass && STATUS_CACHE_MS > 0 && statusAggCache.value && (nowTs - statusAggCache.at) < STATUS_CACHE_MS) {
        return statusAggCache.value;
      }
      if (!proveHud && statusAggInflight) {
        return statusAggInflight;
      }
      if (proveHud && statusAggInflight) {
        try { await statusAggInflight; } catch {}
      }
      const runAgg = (async () => {
      const allPerfis = fileStore.loadPerfisJson() || [];
      const baseMap = new Map();
      for (const p of allPerfis) {
        baseMap.set(p.nome, {
          nome: p.nome,
          label: p.label || null,
          cidade: p.cidade,
          uaPresetId: p.uaPresetId,
          active: false, trabalhando: false, configurando: false, humanControl: false,
          stockAccountId: (p.stockAccountId || p.stock_account_id)
            ? (Number(p.stockAccountId || p.stock_account_id) || null)
            : null,
          issuesCount: 0,
          ramMB: null, cpuPercent: null, numPages: null,
          robeFrozenUntil: null, frozenReason: null, frozenAt: null, frozenSetBy: null,
          activationHeldUntil: null, killGuardUntil: null, reopenAt: null,
          openBackoffMs: null, lastSwapAt: null, lastSwapPeer: null, swapCooldown: null, whyNotOpen: null,
          manifestStatus: null, closingReason: null
        });
      }

      let autoModePick = null;
      let sysPick = null;
      let serverConfigPick = null;
      let buildPick = null;
      let lastEngineEvent = null;
      let lastEngineEventAt = null;
      const nodesDebug = [];
      const robesByNode = new Map();
      const queueByNode = new Map();
      const warningParts = [];
      const missingIdx = [];
      const staleFallback = new Map();

      const pushNodeDebug = (payload, source, i, ageMs, extra = null) => {
        if (!payload || !Array.isArray(payload.perfis)) return false;
        try {
          nodesDebug.push(Object.assign({
            node: i + 1,
            source,
            ok: true,
            journalAgeMs: (typeof ageMs === 'number') ? ageMs : null,
            pid: payload && payload._debug ? payload._debug.pid : null,
            buildTag: payload && payload._debug ? (payload._debug.buildTag || null) : null,
            controllersCount: payload && payload._debug ? payload._debug.controllersCount : null,
            shardSize: payload && payload._debug ? payload._debug.shardSize : null
          }, extra || {}));
        } catch {}
        return true;
      };

      const claimedByRpc = new Set();
      const paintedNames = new Set();
      const rpcChromeOpen = new Set();
      let painted = 0;
      const journalNameInNode = (i, nome) => {
        const n = String(nome || '');
        if (!n) return false;
        try {
          const shard = children[i] && children[i].shard;
          if (shard && typeof shard.has === 'function' && shard.size) return shard.has(n);
        } catch {}
        return false;
      };
      const rowChromeOpen = (p) => !!(p && (
        p.active === true || p.humanControl === true || p.trabalhando === true || p.configurando === true
      ));
      const applyPayload = (payload, source, i, ageMs) => {
        if (!payload || !Array.isArray(payload.perfis)) return false;
        const isRpc = source === 'rpc_refresh' || source === 'rpc_boot';
        pushNodeDebug(payload, source, i, ageMs);
        for (const p of payload.perfis || []) {
          if (!p || !p.nome) continue;
          const nome = String(p.nome);
          const open = rowChromeOpen(p);
          const inNode = journalNameInNode(i, nome);
          // Jornal de outra célula não pinta. RPC com Chrome vivo pinta, mesmo se o mapa do pai divergir.
          if (!inNode && !(isRpc && open)) continue;
          if (!isRpc && claimedByRpc.has(nome)) continue;
          const dst = baseMap.get(p.nome) || baseMap.get(nome);
          if (dst) {
            const keepLive = isRpc && rpcChromeOpen.has(nome) && !open;
            const keptLive = keepLive ? {
              active: dst.active,
              humanControl: dst.humanControl,
              humanHold: dst.humanHold,
              trabalhando: dst.trabalhando,
              configurando: dst.configurando
            } : null;
            const prevSid = Number(dst.stockAccountId || dst.stock_account_id || 0) || 0;
            Object.assign(dst, p);
            if (keptLive) Object.assign(dst, keptLive);
            else if (isRpc && open) {
              rpcChromeOpen.add(nome);
              liveChromeNode.set(nome, i);
            } else if (isRpc && !open && liveChromeNode.get(nome) === i) {
              liveChromeNode.delete(nome);
              rpcChromeOpen.delete(nome);
            }
            if (isRpc) hudProof.set(nome, { at: Date.now(), open: liveChromeNode.has(nome) || open });
            const nextSid = Number(dst.stockAccountId || dst.stock_account_id || 0) || 0;
            if (prevSid > 0 && !(nextSid > 0)) dst.stockAccountId = prevSid;
            painted += 1;
            paintedNames.add(nome);
          }
          if (isRpc && (inNode || open)) claimedByRpc.add(nome);
        }
        if (payload.robes && typeof payload.robes === 'object') {
          const owned = new Set();
          for (const p of payload.perfis || []) {
            if (!p || !p.nome) continue;
            const nome = String(p.nome);
            if (!journalNameInNode(i, nome) && !(isRpc && rowChromeOpen(p))) continue;
            owned.add(nome);
          }
          const nodeRobes = {};
          for (const nome of owned) {
            if (!isRpc && claimedByRpc.has(nome)) continue;
            const row = payload.robes[nome];
            if (row && typeof row === 'object') nodeRobes[nome] = Object.assign({}, row);
          }
          robesByNode.set(i, nodeRobes);
        }
        if (Array.isArray(payload.robeQueue)) {
          const q = payload.robeQueue.filter((n) => {
            const nome = String(n || '');
            if (!nome) return false;
            if (!journalNameInNode(i, nome) && !rpcChromeOpen.has(nome)) return false;
            if (!isRpc && claimedByRpc.has(nome)) return false;
            return true;
          });
          queueByNode.set(i, q);
        }
        if (!sysPick && payload.sys) sysPick = payload.sys;
        if (!autoModePick && payload.autoMode) autoModePick = payload.autoMode;
        if (!serverConfigPick && payload.serverConfig) serverConfigPick = payload.serverConfig;
        if (!buildPick && payload.build) buildPick = payload.build;
        if (lastEngineEvent == null && payload.last_engine_event != null) lastEngineEvent = payload.last_engine_event;
        if (lastEngineEventAt == null && payload.last_engine_event_at != null) lastEngineEventAt = payload.last_engine_event_at;
        return true;
      };

      // Só a topologia viva. status_node_N leftover (ex.: 5–8 de 8 workers) não entra.
      const considerIdx = [];
      for (let i = 0; i < children.length; i++) considerIdx.push(i);
      const uniqIdx = Array.from(new Set(considerIdx)).sort((a, b) => a - b);

      for (const i of uniqIdx) {
        const slot = children[i];
        const liveChild = cellLiveForStatus(slot);
        const fb = readNodeStatusFile(i);
        if (fb && fb.json && Array.isArray(fb.json.perfis)) {
          const ageSec = Math.round((fb.ageMs || 0) / 1000);
          if (shouldApplyNodeStatusJournal({ liveChild, ageMs: fb.ageMs })) {
            applyPayload(fb.json, `journal(${ageSec}s)`, i, fb.ageMs);
            if (liveChild && Number(fb.ageMs) >= HUD_REFRESH_AGE_MS) {
              pushNodeDebug(fb.json, `journal_deferred_rpc(${ageSec}s)`, i, fb.ageMs, { deferred: true });
            }
          } else {
            pushNodeDebug(fb.json, `stale_ignored(${ageSec}s)`, i, fb.ageMs, { ignored: true, liveChild: !!liveChild });
            if (liveChild) {
              warningParts.push(`node${i + 1}: journal_stale(${ageSec}s)`);
              staleFallback.set(i, fb.json);
            }
          }
        } else if (liveChild) {
          try { nodesDebug.push({ node: i + 1, source: 'none', ok: false }); } catch {}
        }
        // Jornal fresco (worker grava ~1s) já traz aberto/humano/trabalhando.
        // Perguntar à célula em toda pintura trava o index no Abrir Todos e a tela fica no quadro velho.
        // proveHud (renomear/excluir) ainda lê a RAM. Jornal velho também.
        const proveHud = !!(opts && opts.proveHud === true);
        const ageMs = fb && Number.isFinite(Number(fb.ageMs)) ? Number(fb.ageMs) : Number.POSITIVE_INFINITY;
        const journalCoversHud = !proveHud && !!(fb && fb.json && ageMs >= 0 && ageMs < HUD_REFRESH_AGE_MS);
        if (liveChild && missingIdx.indexOf(i) < 0 && !journalCoversHud) {
          missingIdx.push(i);
          if (fb && fb.json && !staleFallback.has(i)) staleFallback.set(i, fb.json);
        }
      }

      // RPC: jornal ausente (boot), jornal além do limiar, OU refresh HUD (cell viva).
      if (missingIdx.length) {
        const noisy = warningParts.length > 0 || missingIdx.some((i) => !staleFallback.has(i));
        if (noisy) {
          try {
            logger.info('[CLUSTER][STATUS] jornal ausente/stale, rpc nesses nodes', {
              nodes: missingIdx.map((i) => i + 1)
            });
          } catch {}
        }
        const rpcResults = await Promise.allSettled(
          missingIdx.map((i) => {
            const callerCap = Math.max(800, Number(opts && opts.timeoutMs) || STATUS_RPC_STALE_MS);
            const timeoutMs = staleFallback.has(i)
              ? Math.min(callerCap, STATUS_RPC_STALE_MS, 2500)
              : Math.min(callerCap, STATUS_TIMEOUT_MS);
            return sendTo(i, 'get-status', {}, { timeoutMs })
              .then((v) => ({ i, v }))
              .catch(() => ({ i, v: null }));
          })
        );
        for (const r of rpcResults) {
          const i = (r.status === 'fulfilled' && r.value) ? r.value.i : null;
          const payload = (r.status === 'fulfilled' && r.value) ? r.value.v : null;
          if (i == null) {
            warningParts.push('rpc_boot_fail');
            continue;
          }
          if (payload && Array.isArray(payload.perfis) && payload.perfis.length) {
            const di = nodesDebug.findIndex((n) => n && n.node === (i + 1) && n.ok === false);
            if (di >= 0) nodesDebug.splice(di, 1);
            applyPayload(payload, staleFallback.has(i) ? 'rpc_refresh' : 'rpc_boot', i, null);
          } else {
            const fbNow = readNodeStatusFile(i);
            const fbJson = (fbNow && fbNow.json && Array.isArray(fbNow.json.perfis))
              ? fbNow.json
              : staleFallback.get(i);
            const ageMs = fbNow && Number.isFinite(Number(fbNow.ageMs))
              ? Number(fbNow.ageMs)
              : Number.POSITIVE_INFINITY;
            if (
              fbJson &&
              Array.isArray(fbJson.perfis) &&
              fbJson.perfis.length &&
              shouldApplyNodeStatusJournal({ liveChild: true, ageMs })
            ) {
              applyPayload(fbJson, 'journal_stale_fallback', i, ageMs);
              warningParts.push(`node${i + 1}: rpc_fail_stale_fallback`);
            } else if (fbJson && Array.isArray(fbJson.perfis)) {
              warningParts.push(`node${i + 1}: rpc_fail_keep_prev`);
            } else {
              warningParts.push(`node${i + 1}: no_journal`);
            }
          }
        }
      }

      const fillUnpaintedFrom = (prev) => {
        if (!prev || !Array.isArray(prev.perfis)) return;
        for (const prevRow of prev.perfis) {
          const nome = prevRow && prevRow.nome ? String(prevRow.nome) : '';
          if (!nome || paintedNames.has(nome)) continue;
          const dst = baseMap.get(prevRow.nome) || baseMap.get(nome);
          if (!dst) continue;
          const prevSid = Number(dst.stockAccountId || dst.stock_account_id || 0) || 0;
          Object.assign(dst, prevRow);
          const nextSid = Number(dst.stockAccountId || dst.stock_account_id || 0) || 0;
          if (prevSid > 0 && !(nextSid > 0)) dst.stockAccountId = prevSid;
          painted += 1;
        }
      };

      let prevAgg = statusAggCache.value;
      if (!(prevAgg && Array.isArray(prevAgg.perfis) && prevAgg.perfis.length)) {
        try {
          const snap = fileStore.readJsonSafe(fileStore.statusPath, null);
          if (snap && Array.isArray(snap.perfis) && snap.perfis.length) prevAgg = snap;
        } catch {}
      }
      fillUnpaintedFrom(prevAgg);
      try {
        const snap = fileStore.readJsonSafe(fileStore.statusPath, null);
        if (snap && Array.isArray(snap.perfis) && snap.perfis.length) {
          fillUnpaintedFrom(snap);
          if (!prevAgg) prevAgg = snap;
        }
      } catch {}

      if (!painted && prevAgg && Array.isArray(prevAgg.perfis) && prevAgg.perfis.some((p) =>
        p && Object.prototype.hasOwnProperty.call(p, 'humanHold'))) {
        return prevAgg;
      }

      let combinedRobes = {};
      let combinedQueue = [];
      for (const i of uniqIdx) {
        const nodeRobes = robesByNode.get(i);
        if (nodeRobes && typeof nodeRobes === 'object') {
          combinedRobes = Object.assign(combinedRobes, nodeRobes);
        }
        const q = queueByNode.get(i);
        if (!Array.isArray(q) || !q.length) continue;
        combinedQueue.push(...q);
      }
      if (prevAgg && prevAgg.robes && typeof prevAgg.robes === 'object') {
        for (const nome of Object.keys(prevAgg.robes)) {
          if (!nome || paintedNames.has(nome) || combinedRobes[nome]) continue;
          const row = prevAgg.robes[nome];
          if (row && typeof row === 'object') combinedRobes[nome] = Object.assign({}, row);
        }
      }
      try {
        const snap = fileStore.readJsonSafe(fileStore.statusPath, null);
        if (snap && snap.robes && typeof snap.robes === 'object') {
          for (const nome of Object.keys(snap.robes)) {
            if (!nome || paintedNames.has(nome) || combinedRobes[nome]) continue;
            const row = snap.robes[nome];
            if (row && typeof row === 'object') combinedRobes[nome] = Object.assign({}, row);
          }
        }
        if (snap && Array.isArray(snap.robeQueue)) {
          for (const n of snap.robeQueue) {
            const nome = String(n || '');
            if (!nome || paintedNames.has(nome)) continue;
            combinedQueue.push(nome);
          }
        }
        if (!sysPick && snap && snap.sys) sysPick = snap.sys;
        if (!autoModePick && snap && snap.autoMode) autoModePick = snap.autoMode;
        if (!serverConfigPick && snap && snap.serverConfig) serverConfigPick = snap.serverConfig;
      } catch {}
      if (prevAgg && Array.isArray(prevAgg.robeQueue)) {
        for (const n of prevAgg.robeQueue) {
          const nome = String(n || '');
          if (!nome || paintedNames.has(nome)) continue;
          combinedQueue.push(nome);
        }
      }
      if (combinedQueue.length) {
        const seen = new Set();
        combinedQueue = combinedQueue.filter(n => {
          if (!n || seen.has(n)) return false;
          seen.add(n);
          return true;
        });
      }
      if (!sysPick && prevAgg && prevAgg.sys) sysPick = prevAgg.sys;
      if (!autoModePick && prevAgg && prevAgg.autoMode) autoModePick = prevAgg.autoMode;
      if (!serverConfigPick && prevAgg && prevAgg.serverConfig) serverConfigPick = prevAgg.serverConfig;

      const perfis = Array.from(baseMap.values());
      const out = {
        perfis,
        robes: combinedRobes,
        robeQueue: combinedQueue,
        autoMode: autoModePick || null,
        sys: sysPick || null,
        serverConfig: serverConfigPick || null,
        build: buildPick || null,
        last_engine_event: lastEngineEvent,
        last_engine_event_at: lastEngineEventAt,
        ts: Date.now(),
        _debug: { nodes: nodesDebug, source: 'journal' }
      };
      try { out.provisionLock = provisionLock.get(); } catch { out.provisionLock = null; }
      if (warningParts.length) out.warning = `partial nodes: ${warningParts.join('; ')}`;

      try {
        const aggPath = path.join(__dirname, '..', 'dados', 'status.json');
        const snap = fileStore.readJsonSafe(fileStore.statusPath, null);
        if (snap && Array.isArray(snap.perfis) && Array.isArray(out.perfis)) {
          const byNome = new Map();
          for (const p of snap.perfis) {
            if (p && p.nome) byNome.set(String(p.nome), p);
          }
          out.perfis = out.perfis.map((p) => {
            if (!p || !p.nome) return p;
            if (paintedNames.has(String(p.nome))) return p;
            const prev = byNome.get(String(p.nome));
            return prev || p;
          });
          if (snap.robes && typeof snap.robes === 'object') {
            if (!out.robes || typeof out.robes !== 'object') out.robes = {};
            for (const nome of Object.keys(snap.robes)) {
              if (!nome || out.robes[nome]) continue;
              const row = snap.robes[nome];
              if (row && typeof row === 'object') out.robes[nome] = Object.assign({}, row);
            }
          }
        }
        if (!painted && prevAgg && Array.isArray(prevAgg.perfis) && prevAgg.perfis.length) {
          statusAggCache = { at: Date.now(), value: prevAgg };
          return prevAgg;
        }
        fileStore.writeJsonAtomic(aggPath, out);
      } catch {}

      statusAggCache = { at: Date.now(), value: out };
      return out;
      })();
      statusAggInflight = runAgg.finally(() => { statusAggInflight = null; });
      return runAgg;
    }
    if (type === 'unfreeze-all' || type === 'robes-release-all') {
      const timeoutMs = type === 'robes-release-all'
        ? Math.max(Number(opts && opts.timeoutMs || 0) || 0, 120000)
        : (opts && opts.timeoutMs);
      const sendOpts = Object.assign({}, opts || {}, timeoutMs ? { timeoutMs } : {});
      const results = await Promise.all(children.map((_, i) => sendTo(i, type, payload, sendOpts)));
      const allOk = results.every(r => r && r.ok !== false);
      if (type === 'robes-release-all') {
        const enqueued = results.reduce((s, r) => s + (Number(r && r.enqueued || 0) || 0), 0);
        const cleared = results.reduce((s, r) => s + (Number(r && r.cleared || 0) || 0), 0);
        const awaitingKept = results.reduce((s, r) => s + (Number(r && r.awaitingKept || 0) || 0), 0);
        const stillPronto = [];
        const blockedLimitPosting = [];
        for (const r of results) {
          if (r && Array.isArray(r.stillPronto)) stillPronto.push(...r.stillPronto);
          if (r && Array.isArray(r.blockedLimitPosting)) {
            blockedLimitPosting.push(...r.blockedLimitPosting);
          }
        }
        try {
          logger.info('[CLUSTER] robes-release-all aggregate', {
            enqueued,
            cleared,
            awaitingKept,
            stillPronto: stillPronto.length,
            blockedLimitPosting: blockedLimitPosting.length,
            nodes: results.map((r, i) => ({
              node: i + 1,
              ok: !!(r && r.ok !== false),
              enqueued: Number(r && r.enqueued || 0) || 0,
              working: Number(r && r.working || 0) || 0,
              stillPronto: Array.isArray(r && r.stillPronto) ? r.stillPronto.length : null,
              blockedLimitPosting: Array.isArray(r && r.blockedLimitPosting) ? r.blockedLimitPosting.length : null,
              error: r && r.error ? String(r.error).slice(0, 80) : null
            }))
          });
        } catch {}
        return allOk
          ? { ok: true, enqueued, cleared, awaitingKept, stillPronto, blockedLimitPosting, nodes: results.length, results }
          : { ok: false, error: 'partial_fail', enqueued, cleared, awaitingKept, stillPronto, blockedLimitPosting, results };
      }
      return allOk ? { ok: true } : { ok: false, error: 'partial_fail' };
    }
    // para comandos por perfil, assegura roteamento
    if (nome && route[nome] === undefined) {
      await ensureAssigned(nome, 'on_demand_send');
    }
    try {
      const i = findChildByPerfil(nome);
      const nomeKey = String(nome);
      const live = liveChromeNode.get(nomeKey);
      const operatorBrowser = type === 'invoke_human' || type === 'human-resume' || type === 'deactivate' || type === 'activate' || type === 'configure' || type === 'login_remediate' || type === 'start_work' || type === 'anuncio-coleta-task';
      if (operatorBrowser && typeof live === 'number' && live !== i && children[live]) {
        if (type === 'deactivate') {
          const both = await Promise.all([
            sendTo(live, type, payload, opts),
            sendTo(i, type, payload, opts)
          ]);
          const liveRes = both[0];
          const routeRes = both[1];
          if (liveRes && liveRes.ok === true && routeRes && routeRes.ok === true) {
            return { ok: true };
          }
          return (liveRes && liveRes.ok !== true)
            ? liveRes
            : (routeRes || { ok: false, error: 'deactivate_failed' });
        }
        const livePayload = (type === 'human-resume')
          ? Object.assign({}, payload, { noReconcile: true })
          : payload;
        const liveRes = await sendTo(live, type, livePayload, opts);
        const err = String(liveRes && liveRes.error || '');
        const transport = !liveRes || /timeout|send_failed|child_not_found|cell_socket/i.test(err);
        const gone = /wrong_shard|não está aberto|nao esta aberto|browser_not_connected/i.test(err);
        const resumedNowhere = !!(liveRes && liveRes.reconciled === 'no_browser_activate_scheduled');
        if (liveRes && liveRes.ok === true && !resumedNowhere) return liveRes;
        if (transport || gone || resumedNowhere) {
          if (liveChromeNode.get(nomeKey) === live) liveChromeNode.delete(nomeKey);
        } else {
          return liveRes;
        }
      }
      return sendWithShardRepair(i, type, payload, opts);
    } catch (err) {
      if (String(err).startsWith('Error: profile_not_assigned_to_any_worker')) {
        return { ok: false, error: 'profile_not_assigned' };
      }
      throw err;
    }
  }

  function resumeAfterStop() {
    try { cellLifecycle.setCellsStopped(false); } catch {}
    isShuttingDown = false;
  }

  function haltRespawn() {
    isShuttingDown = true;
    try { cellLifecycle.setCellsStopped(true); } catch {}
    for (const c of children) {
      if (!c) continue;
      c.deadHandled = true;
      try { if (c.socket) c.socket.destroy(); } catch {}
      c.socket = null;
      c.netSend = null;
    }
  }

  function beginStop() {
    haltRespawn();
    try { statusAggCache = { at: 0, value: null }; } catch {}
    try { if (standbySweep && typeof standbySweep.stop === 'function') standbySweep.stop(); } catch {}
    try { perfisWatcher && perfisWatcher.close && perfisWatcher.close(); } catch {}
  }

  async function detach() {
    beginStop();
    try { cellForensic.append('cell_maestro_detach', { cells: children.length, pids: children.map((c) => c.pid) }); } catch {}
    try { logger.info('[CLUSTER] maestro detach: células seguem vivas', { cells: children.length }); } catch {}
  }

  async function kill() {
    beginStop();
    try { cellLifecycle.stopAllCells({ reason: 'maestro_kill' }); } catch {}
    try { require('./orphanReaper.js').reapAllConvenienteChrome('maestro_kill'); } catch {}
  }

  async function ensureCellsRunning(reason = 'ensure') {
    const why = String(reason || 'ensure');
    if (cellLifecycle.isCellsStopped()) {
      return { ok: false, error: 'cells_stopped', nodes: 0, want: 0, reason: why };
    }
    isShuttingDown = false;
    const want = Math.max(1, blocks.length || children.length || 1);
    while (children.length < want) {
      const idx = children.length;
      children.push({
        id: idx,
        proc: null,
        pending: new Map(),
        shard: new Set(blocks[idx] || []),
        pid: null,
        port: cellRegistry.portForIdx(idx),
        socket: null,
        netSend: null,
        adopted: false,
        deadHandled: true
      });
    }
    const started = [];
    await Promise.all(children.map(async (c, idx) => {
      if (cellLifecycle.isCellsStopped()) return;
      if (cellChannelAlive(c)) { started.push(idx + 1); return; }
      const port = c.port || cellRegistry.portForIdx(idx);
      const owner = cellRegistry.tcpListenPid(port);
      if (owner > 0 && (cellLifecycle.isProvenCellEntryPid(owner) || cellLifecycle.isLikelyCellListenPid(owner))) {
        c.pid = owner;
        c.deadHandled = false;
        if (!c.socket) {
          try { await connectCellSocket(c, idx); } catch {}
        }
        started.push(idx + 1);
        return;
      }
      const shardNames = (c.shard && c.shard.size) ? Array.from(c.shard) : (blocks[idx] || []);
      try {
        const fresh = await spawnWorker(idx, shardNames, { replace: false });
        if (!fresh || !fresh.pid) {
          c.proc = null;
          c.pid = null;
          c.socket = null;
          c.netSend = null;
          c.deadHandled = true;
          return;
        }
        c.proc = fresh.proc;
        c.pending = fresh.pending;
        c.pid = fresh.pid;
        c.port = fresh.port;
        c.socket = fresh.socket;
        c.netSend = fresh.netSend;
        c.adopted = !!fresh.adopted;
        c.deadHandled = false;
        c.shard = fresh.shard;
        started.push(idx + 1);
      } catch (e) {
        logger.error('[CLUSTER] ensure cell falhou', { idx: idx + 1, error: (e && e.message) || e });
      }
    }));
    try {
      const keep = children.map((c) => c && c.pid).filter(Boolean);
      cellLifecycle.reapForeignCellEntries(keep);
    } catch {}
    try {
      cellForensic.append('cell_ensure', {
        reason: String(reason || 'ensure').slice(0, 80),
        started: started.length,
        want
      });
    } catch {}
    try {
      logger.info('[CLUSTER] ensure cells', {
        reason: String(reason || 'ensure'),
        started: started.length,
        want
      });
    } catch {}
    return {
      ok: started.length > 0,
      nodes: started.length,
      want,
      reason: String(reason || 'ensure')
    };
  }

  // Watcher: conta nova / conta apagada. Grow ao vivo; não reshuffle.
  // CLUSTER_AUTO_REBALANCE=0 desliga. Default ligado.
  (function watchPerfisJson(){
    const perfisFile = path.join(__dirname, '..', 'dados', 'perfis.json');
    const enabled = String(process.env.CLUSTER_AUTO_REBALANCE || '1') !== '0';
    if (!enabled) {
      logger.info('[CLUSTER][REB] watcher disabled (CLUSTER_AUTO_REBALANCE=0)');
      return;
    }
    let timer = null;
    try {
      perfisWatcher = fs.watch(perfisFile, { persistent: false }, () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          rebalance('watcher:perfis.json').catch(e => logger.warn('[CLUSTER][REB] watcher error', { error: e && e.message || e }));
        }, 150);
      });
    } catch (e) {
      logger.warn('[CLUSTER] fs.watch perfis.json falhou; cadastro ainda cresce via API/ensureAssigned.', { error: e && e.message || e });
    }
  })();

  async function reshuffleFairIfIdle(reason = 'open_all') {
    if (isShuttingDown || cellLifecycle.isCellsStopped()) return { ok: false, error: 'shutting_down', reshuffled: false };
    const checks = await Promise.all(
      children.map((_, i) => sendTo(i, 'shard-busy-count', {}, { timeoutMs: 8000 }))
    );
    let connected = 0;
    let unknown = 0;
    for (const r of checks) {
      if (!r || r.ok === false) unknown += 1;
      else connected += Math.max(0, Number(r.connected) || 0);
    }
    if (unknown > 0 || connected > 0) {
      logger.info('[CLUSTER][REB] fair_reshuffle skipped', {
        reason: String(reason || ''),
        connected,
        unknown,
        nodes: children.length
      });
      return { ok: true, reshuffled: false, connected, unknown, nodes: children.length };
    }
    const namesNow = (fileStore.loadPerfisJson() || []).map((p) => p && p.nome).filter(Boolean);
    const fair = planFairReshuffle({ names: namesNow, nodes: Math.max(1, children.length) });
    await applyShardsToWorkers(fair.nextShards, String(reason || 'open_all') + ':fair_idle');
    logger.info('[CLUSTER][REB] fair_reshuffle', {
      reason: String(reason || ''),
      accounts: fair.accounts,
      nodes: fair.nodes,
      sizes: fair.nextShards.map((s) => s.length)
    });
    return {
      ok: true,
      reshuffled: true,
      connected: 0,
      unknown: 0,
      accounts: fair.accounts,
      nodes: fair.nodes,
      sizes: fair.nextShards.map((s) => s.length)
    };
  }

  function chromeProvado(nome) {
    const row = hudProof.get(String(nome || ''));
    if (!row || !(row.at > 0) || (Date.now() - row.at) > 15000) return null;
    return row.open === true;
  }

  return { plan, children, sendWorkerCommand, kill, detach, beginStop, haltRespawn, resumeAfterStop, ensureCellsRunning, rebalance, reshuffleFairIfIdle, chromeProvado, silentConsole, adopting };
}

module.exports = { createCluster, workerStdioSlots, resolveClusterSilentConsole, shouldApplyNodeStatusJournal };
