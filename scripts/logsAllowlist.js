'use strict';

const fsSync = require('fs');
const path = require('path');

function addArchivedLogKeys(allow, dir, filePrefix, keyPrefix, maxN) {
  try {
    if (!allow || !dir || !fsSync.existsSync(dir)) return;
    const re = new RegExp(
      '^' + String(filePrefix || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\.\\d{8}-\\d{6}\\.jsonl$'
    );
    const cap = Math.max(1, Math.min(32, Number(maxN || 16) || 16));
    const hits = fsSync.readdirSync(dir)
      .filter((n) => re.test(String(n || '')))
      .map((name) => {
        const full = path.join(dir, name);
        let mtimeMs = 0;
        try { mtimeMs = Number(fsSync.statSync(full).mtimeMs || 0) || 0; } catch {}
        return { name, full, mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .slice(0, cap);
    for (const row of hits) {
      const stamp = String(row.name || '').replace(/^.*\.(\d{8}-\d{6})\.jsonl$/i, '$1');
      const key = `${keyPrefix}_${stamp}`;
      if (!allow[key]) allow[key] = row.full;
    }
  } catch {}
}

function logsAllowlist() {
  const base = path.join(__dirname, '..', 'dados');
  const repo = path.join(__dirname, '..');
  const perfisDir = path.join(base, 'perfis');
  function safeKey(v) {
    return String(v || '')
      .trim()
      .replace(/[^\w.-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 180);
  }
  function collectProfileNames() {
    const set = new Set();
    try {
      const desiredPath = path.join(base, 'desired.json');
      if (fsSync.existsSync(desiredPath)) {
        const desired = JSON.parse(fsSync.readFileSync(desiredPath, 'utf8'));
        const perfisObj = (desired && typeof desired === 'object' && desired.perfis && typeof desired.perfis === 'object')
          ? desired.perfis
          : null;
        if (perfisObj) {
          for (const nome of Object.keys(perfisObj)) {
            const n = String(nome || '').trim();
            if (n) set.add(n);
          }
        }
      }
    } catch {}
    try {
      if (fsSync.existsSync(perfisDir)) {
        const ents = fsSync.readdirSync(perfisDir, { withFileTypes: true });
        for (const ent of ents) {
          if (!ent || !ent.isDirectory || !ent.isDirectory()) continue;
          const n = String(ent.name || '').trim();
          if (n) set.add(n);
        }
      }
    } catch {}
    return Array.from(set);
  }
  const allow = {
    logger: path.join(base, 'logger.log'),
    issues_fallback: path.join(base, 'issues_fallback.log'),
    desired: path.join(base, 'desired.json'),
    perfis: path.join(base, 'perfis.json'),
    status: path.join(base, 'status.json'),
    provision_audit: path.join(base, 'provision_audit.jsonl'),
    connect_lane_events: path.join(base, 'connect_lane_events.jsonl'),
    connect_lane_fail: path.join(base, 'connect_lane_fail.json'),
    server_runtime_config: path.join(base, 'server_runtime_config.json'),
    server_runtime_config_last_good: path.join(base, 'server_runtime_config.last-good.json'),
    server_runtime_config_stamp: path.join(base, 'server_runtime_config.stamp.json'),
    ct_config: path.join(base, 'ct_config.json'),
    delta_thread_state: path.join(base, 'delta_thread_state.json'),
    delta_queue: path.join(base, 'mensagens_pendentes.jsonl'),
    delta_queue_cursor: path.join(base, 'mensagens_pendentes.cursor.json'),
    edge_reply_outbox: path.join(base, 'edge_delta_reply', 'outbox.jsonl'),
    edge_reply_cursor: path.join(base, 'edge_delta_reply', 'cursor.json'),
    delta_pump_lock: path.join(base, 'mensagens_pendentes.pump.lock'),
    delta_pump_kick: path.join(base, 'mensagens_pendentes.pump.kick'),
    delta_deadletter: path.join(base, 'mensagens_pendentes.deadletter.jsonl'),
    delta_deadletter_cursor: path.join(base, 'mensagens_pendentes.deadletter.cursor.json'),
    forensic_triagem: path.join(base, 'forensic_triagem.log'),
    forensic_triagem_1: path.join(base, 'forensic_triagem.log.1'),
    forensic_triagem_2: path.join(base, 'forensic_triagem.log.2'),
    forensic_triagem_3: path.join(base, 'forensic_triagem.log.3'),
    forensic_edge: path.join(base, 'forensic_edge.log'),
    leads_brutos: path.join(base, 'leads_brutos.jsonl'),
    leads_brutos_1: path.join(base, 'leads_brutos.jsonl.1'),
    leads_brutos_2: path.join(base, 'leads_brutos.jsonl.2'),
    leads_brutos_3: path.join(base, 'leads_brutos.jsonl.3'),
    login_required_events: path.join(base, 'login_required_events.jsonl'),
    login_remediate_evidence: path.join(base, 'login_remediate_evidence.jsonl'),
    messenger_pin: path.join(base, 'messenger_pin.jsonl'),
    governor_snapshots: path.join(base, 'governor_snapshots.jsonl'),
    standby_sweep: path.join(base, 'logs', 'standby_sweep.jsonl'),
    standby_sweep_last: path.join(base, 'standby_sweep_last.json'),
    migrations: path.join(base, 'migrations.jsonl'),
    updates: path.join(base, 'updates.jsonl'),
    git_head: path.join(repo, '.git', 'HEAD'),
    git_main_ref: path.join(repo, '.git', 'refs', 'heads', 'main'),
    provision_lock: path.join(base, 'provision_lock.json'),
    commands: path.join(base, 'commands.log'),
    robe_v2_queue: path.join(base, 'robe_v2_queue.json'),
    service_stdout: path.join(base, 'service_stdout.log'),
    service_stderr: path.join(base, 'service_stderr.log'),
    index_lifecycle: path.join(base, 'index_lifecycle.jsonl'),
    index_lifecycle_prev: path.join(base, 'index_lifecycle.prev.jsonl'),
    index_handle_pulse: path.join(base, 'index_handle_pulse.jsonl'),
    index_handle_pulse_prev: path.join(base, 'index_handle_pulse.prev.jsonl'),
    index_heartbeat: path.join(base, 'index_heartbeat.json'),
    restart_full_status: path.join(base, 'restart_full_status.json'),
    restart_full_pending: path.join(base, 'restart_full_pending.json'),
    index_boot_context: path.join(base, 'index_boot_context.json'),
    node_runtime_last: path.join(base, 'node_runtime_last.json'),
    node_runtime_events: path.join(base, 'node_runtime_events.jsonl'),
    cell_registry: path.join(base, 'cells', 'registry.json'),
    cell_events: path.join(base, 'cells', 'events.jsonl'),
    cell_events_prev: path.join(base, 'cells', 'events.prev.jsonl'),
    cell_last: path.join(base, 'cells', 'last.json'),
    windows_forensic_last: path.join(base, 'windows_forensic_last.json'),
    windows_forensic_deep_last: path.join(base, 'windows_forensic_deep_last.json'),
    windows_tuning: path.join(base, 'logs', 'windows_tuning.log'),
    windows_tuning_prev: path.join(base, 'logs', 'windows_tuning.prev.log'),
    windows_tuning_state: path.join(base, 'logs', 'windows_tuning.state.json'),
    windows_tuning_forensic: path.join(base, 'logs', 'windows_tuning.forensic.jsonl'),
    windows_tuning_forensic_prev: path.join(base, 'logs', 'windows_tuning.forensic.prev.jsonl'),
    windows_pagefile_state: path.join(base, 'logs', 'windows_pagefile.state.json'),
    windows_pagefile_forensic: path.join(base, 'logs', 'windows_pagefile.forensic.jsonl'),
    windows_pagefile_reboot: path.join(base, 'logs', 'windows_pagefile.REBOOT.txt'),
    porteiro_log: 'C:\\auto_vigia\\logs\\porteiro.log',
    porteiro_ensure_log: 'C:\\auto_vigia\\logs\\porteiro_ensure.log',
    process_sentinel: path.join(base, 'process_sentinel.jsonl'),
    process_sentinel_state: path.join(base, 'process_sentinel_state.json'),
    process_sentinel_incident: path.join(base, 'process_sentinel_last_incident.json'),
    process_sentinel_install: path.join(base, 'process_sentinel_install.json'),
    crash_hammer: path.join(base, 'crash_hammer.jsonl'),
    crash_hammer_last: path.join(base, 'crash_hammer_last.json'),
    index_host_exit: path.join(base, 'index_host_exit.jsonl'),
    crash_nativo_index: path.join(base, 'logs', 'crash_nativo_index.log'),
    crash_nativo_index_prev: path.join(base, 'logs', 'crash_nativo_index.prev.log'),
    crash_nativo_index_out: path.join(base, 'logs', 'crash_nativo_index.out.log'),
    forensic_node_reports_index: path.join(base, 'forensic_node_reports_index.json'),
    multi_engine_last: path.join(base, 'multi_engine_last.json'),
    multi_engine_log: path.join(base, 'logs', 'multi_engine.log'),
    server_event_bridge: path.join(base, 'server_event_bridge.log')
  };
  try {
    const nomes = collectProfileNames();
    for (const nome of nomes) {
      const sk = safeKey(nome);
      if (!sk) continue;
      allow[`virtus_step_${sk}`] = path.join(perfisDir, nome, 'virtus-step.log');
      allow[`virtus_turn_history_${sk}`] = path.join(perfisDir, nome, 'virtus_turn_history.json');
      allow[`robe_step_${sk}`] = path.join(perfisDir, nome, 'robe-step.log');
      if (/^[a-zA-Z0-9_-]{1,180}$/.test(nome)) {
        allow[`published_history_${sk}`] = path.join(base, 'published_history', nome, 'published_history.json');
      }
      require('./idFailureLogKeys').add(allow,path.join(base,'diag','id'),nome,sk);
      // Journals contain operation/closure state, never browser credentials.
      for (const stream of ['virtus_observe', 'virtus_reply', 'virtus_human', 'publish', 'identity', 'renew', 'provision']) {
        const hash = require('crypto').createHash('sha256').update(nome + '\0' + stream).digest('hex');
        allow[`carrier_journal_${sk}_${stream}`] = path.join(base, 'carrier_v2_operations', hash + '.json');
        allow[`carrier_lock_${sk}_${stream}`] = path.join(base, 'carrier_v2_operations', hash + '.json.lock');
      }
      allow[`chats_respondidos_${sk}`] = path.join(perfisDir, nome, 'chats_respondidos.json');
    }
  } catch {}
  const statusNodeMax = Math.max(8, parseInt(process.env.STATUS_NODE_ALLOWLIST_MAX || '24', 10) || 24);
  for (let i = 1; i <= statusNodeMax; i += 1) {
    allow[`status_node_${i}`] = path.join(base, `status_node_${i}.json`);
  }
  const cellNativeMax = Math.max(8, parseInt(process.env.CELL_NATIVE_ALLOWLIST_MAX || '8', 10) || 8);
  for (let i = 1; i <= cellNativeMax; i += 1) {
    allow[`cell_${i}_native`] = path.join(base, 'logs', `cell_${i}_native.log`);
  }
  try {
    const native = require('./nativeCrashLog.js');
    const reports = native.listRecentReports(5);
    for (let i = 0; i < reports.length; i += 1) {
      allow['node_report_' + (i + 1)] = reports[i].full;
    }
  } catch {}
  addArchivedLogKeys(allow, path.join(base, 'logs'), 'index_lifecycle', 'life_arch', 16);
  addArchivedLogKeys(allow, path.join(base, 'logs'), 'index_handle_pulse', 'pulse_arch', 16);
  addArchivedLogKeys(allow, path.join(base, 'logs'), 'cell_events', 'cell_arch', 16);
  addArchivedLogKeys(allow, path.join(base, 'logs'), 'provision_audit', 'provision_arch', 4);
  const provisionArchives = Object.keys(allow).filter(key => key.startsWith('provision_arch_'));
  provisionArchives.forEach((key, index) => { allow[`provision_audit_previous_${index + 1}`] = allow[key]; });
  const latestProvisionArchive = provisionArchives[0];
  if (latestProvisionArchive) allow.provision_audit_previous = allow[latestProvisionArchive];
  return allow;
}

module.exports = { logsAllowlist, addArchivedLogKeys };
