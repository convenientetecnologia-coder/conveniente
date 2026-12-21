'use strict';

// Server settings; the sampled deadlines below belong to one account only.
const MINUTE = 60000;
const DEFAULTS = Object.freeze({
  enabled: false,
  openMinMinutes: 20, openMaxMinutes: 40,
  restMinMinutes: 15, restMaxMinutes: 30,
  hotMinMinutes: 40, hotMaxMinutes: 90,
  peakEnabled: false, peakWindows: Object.freeze([]),
  peakOpenMinMinutes: 40, peakOpenMaxMinutes: 60,
  peakRestMinMinutes: 8, peakRestMaxMinutes: 15,
  workStart: '06:00', workEnd: '23:00',
  nightEnabled: true, nightOpenMinMinutes: 20, nightOpenMaxMinutes: 40,
  nightRestMinMinutes: 15, nightRestMaxMinutes: 30,
  restBeforeRobe: true, beforeRobeRestMinMinutes: 20, beforeRobeRestMaxMinutes: 40,
  restAfterRobe: false, afterRobeOpenMinMinutes: 2, afterRobeOpenMaxMinutes: 5,
  maxLinkedSessionMinutes: 360, keepOpenBeforeRobeMinutes:30
});
const NUMBERS = Object.freeze({
  openMinMinutes: [1, 480], openMaxMinutes: [1, 480],
  restMinMinutes: [1, 240], restMaxMinutes: [1, 240],
  hotMinMinutes: [1, 480], hotMaxMinutes: [1, 480],
  peakOpenMinMinutes: [1, 480], peakOpenMaxMinutes: [1, 480],
  peakRestMinMinutes: [1, 240], peakRestMaxMinutes: [1, 240],
  nightOpenMinMinutes: [1, 480], nightOpenMaxMinutes: [1, 480],
  nightRestMinMinutes: [1, 240], nightRestMaxMinutes: [1, 240],
  beforeRobeRestMinMinutes: [1, 120], beforeRobeRestMaxMinutes: [1, 120],
  afterRobeOpenMinMinutes: [0, 60], afterRobeOpenMaxMinutes: [0, 60],
  maxLinkedSessionMinutes: [30, 720], keepOpenBeforeRobeMinutes: [1, 120]
});
const localTime = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'America/Sao_Paulo', hourCycle: 'h23',
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit'
});
function minuteOf(text) {
  if (typeof text !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(text)) return NaN;
  const [h, m] = text.split(':').map(Number);
  return h * 60 + m;
}
function validate(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return ['sessionRhythm_invalido'];
  const errors = [], merged = { ...DEFAULTS, ...raw };
  for (const key of Object.keys(raw)) if (!(key in DEFAULTS)) errors.push('sessionRhythm.' + key + '_desconhecido');
  for (const key of ['enabled', 'peakEnabled', 'nightEnabled', 'restBeforeRobe', 'restAfterRobe']) if (typeof merged[key] !== 'boolean') errors.push('sessionRhythm.' + key + '_invalido');
  for (const [key, [low, high]] of Object.entries(NUMBERS)) {
    if (!Number.isSafeInteger(merged[key]) || merged[key] < low || merged[key] > high) errors.push('sessionRhythm.' + key + '_invalido');
  }
  for (const base of ['open', 'rest', 'hot', 'peakOpen', 'peakRest', 'nightOpen', 'nightRest', 'beforeRobeRest', 'afterRobeOpen']) {
    if (merged[base + 'MinMinutes'] > merged[base + 'MaxMinutes']) errors.push('sessionRhythm.' + base + '_intervalo_invalido');
  }
  for (const key of ['workStart', 'workEnd']) if (!Number.isFinite(minuteOf(merged[key]))) errors.push('sessionRhythm.' + key + '_invalido');
  if (merged.workStart === merged.workEnd) errors.push('sessionRhythm.work_intervalo_invalido');
  if (!Array.isArray(merged.peakWindows) || merged.peakWindows.length > 24) errors.push('sessionRhythm.peakWindows_invalido');
  else for (const window of merged.peakWindows) {
    if (!window || typeof window !== 'object' || Array.isArray(window) || Object.keys(window).some(k => !['start', 'end'].includes(k)) ||
        !Number.isFinite(minuteOf(window.start)) || !Number.isFinite(minuteOf(window.end)) || window.start === window.end) errors.push('sessionRhythm.peakWindows_intervalo_invalido');
  }
  return errors;
}
function normalize(raw = {}) {
  const value = validate(raw).length ? { ...DEFAULTS } : { ...DEFAULTS, ...raw };
  return { ...value, peakWindows: value.peakWindows.map(w => ({ start: w.start, end: w.end })) };
}
function localParts(now) {
  const parts = Object.fromEntries(localTime.formatToParts(now).filter(p => p.type !== 'literal').map(p => [p.type, Number(p.value)]));
  return { ...parts, minuteOfDay: parts.hour * 60 + parts.minute };
}
function contains(minute, start, end) {
  return start < end ? minute >= start && minute < end : minute >= start || minute < end;
}
function bandAt(now, config) {
  const minute = localParts(now).minuteOfDay;
  if (!contains(minute, minuteOf(config.workStart), minuteOf(config.workEnd))) return 'night';
  return config.peakEnabled && config.peakWindows.some(w => contains(minute, minuteOf(w.start), minuteOf(w.end))) ? 'peak' : 'normal';
}
function positive(value) { return Number.isFinite(value) && value > 0 ? value : 0; }

class SessionRhythm {
  constructor({ state, clock = Date.now, random = Math.random, config = () => ({}) }) {
    this.state = state;
    this.clock = clock;
    this.random = random;
    this.config = config;
    this.live = false;
  }
  settings() { return normalize(this.config()); }
  enabled() { return this.settings().enabled; }
  draw(min, max) {
    const ticket = Math.max(0, Math.min(1 - Number.EPSILON, Number(this.random()) || 0));
    return min + Math.floor(ticket * (max - min + 1));
  }
  range(kind, band, cfg = this.settings()) {
    const prefix = ['peak', 'night'].includes(band) ? band + kind[0].toUpperCase() + kind.slice(1) : kind;
    return this.draw(cfg[prefix + 'MinMinutes'] * MINUTE, cfg[prefix + 'MaxMinutes'] * MINUTE);
  }
  nextMorning(now, cfg) {
    // Resolve the next local opening using Intl, rather than the host timezone
    // or an assumed UTC offset. Search minutes also covers clock transitions.
    let next = now - ((now % MINUTE) + MINUTE) % MINUTE + MINUTE;
    const target = minuteOf(cfg.workStart);
    for (let i = 0; i < 1800; i++, next += MINUTE) {
      if (localParts(next).minuteOfDay === target) return next;
    }
    throw Error('virtus_session_opening_time_unresolved');
  }
  changed() { this.state.rhythmDirty = true; }
  opened(startedAt = this.clock()) {
    const now = this.clock(), cfg = this.settings(), s = this.state;
    if (!cfg.enabled) return;
    this.live = true;
    if (positive(s.sessionOpenedAt) === startedAt && positive(s.sessionUntil)) return;
    const band = bandAt(now, cfg);
    s.sessionRhythmVersion = 1;
    s.sessionOpenedAt = startedAt;
    s.sessionBand = band;
    s.sessionConfig = JSON.stringify(cfg);
    s.sessionUntil = Math.max(now + this.range('open', band, cfg), positive(s.hotUntil));
    s.phase = now < positive(s.hotUntil) ? 'hot' : 'checking';
    s.nextOpenAt = 0;
    this.changed();
  }
  syncOpen() {
    const cfg = this.settings(), s = this.state, now = this.clock();
    if (!cfg.enabled || !this.live || ['rest', 'new'].includes(s.phase)) return;
    if (!positive(s.sessionOpenedAt) || !positive(s.sessionUntil)) this.opened(now);
    const band = bandAt(now, cfg), signature = JSON.stringify(cfg);
    if (s.sessionBand === band && s.sessionConfig === signature) return;
    if (band !== 'night' || cfg.nightEnabled) {
      if (s.sessionConfig !== signature) {
        // A panel change applies to the current cold session from its actual
        // start. Any already established conversation deadline takes priority.
        s.sessionUntil = Math.max(s.sessionOpenedAt + this.range('open', band, cfg), positive(s.hotUntil));
      } else if (band === 'peak') {
        s.sessionUntil = Math.max(positive(s.sessionUntil), now + this.range('open', band, cfg));
      }
    }
    s.sessionBand = band; s.sessionConfig = signature; this.changed();
  }
  interaction() {
    const now = this.clock(), cfg = this.settings(), s = this.state;
    if (!cfg.enabled) return false;
    const until = now + this.draw(cfg.hotMinMinutes * MINUTE, cfg.hotMaxMinutes * MINUTE);
    s.hotUntil = Math.max(positive(s.hotUntil), until);
    s.hotMinUntil = s.hotUntil;
    s.sessionUntil = Math.max(positive(s.sessionUntil), s.hotUntil);
    s.nextOpenAt = 0; s.phase = 'hot'; this.changed();
    return true;
  }
  reconcileRest() {
    const now = this.clock(), cfg = this.settings(), s = this.state;
    if (!cfg.enabled) return;
    const band = bandAt(now, cfg);
    if (band === 'night' && !cfg.nightEnabled) {
      const local = localParts(now);
      const key = [local.year, local.month, local.day, cfg.workStart, cfg.workEnd].join(':');
      if (s.nightKey !== key || positive(s.nextOpenAt) <= now) {
        s.nextOpenAt = this.nextMorning(now, cfg) + this.draw(0, 5 * MINUTE);
        s.nightKey = key; this.changed();
      }
      return;
    }
    if (s.phase !== 'rest' || positive(s.nextOpenAt) <= now) return;
    // An overnight rest never carries an account past its own opening pass.
    const minute = localParts(now).minuteOfDay;
    const opening = minuteOf(cfg.workStart);
    const day = localParts(now), morningKey = [day.year, day.month, day.day].join(':');
    if (s.phase === 'rest' && minute >= opening && minute < opening + 30 && s.morningKey !== morningKey) {
      s.nextOpenAt = Math.min(s.nextOpenAt, now + this.draw(0, 5 * MINUTE));
      s.morningKey = morningKey; this.changed();
    }
    if (cfg.restBeforeRobe && !cfg.restAfterRobe && s.restKind === 'before_robe_rest' && s.nextOpenAt === s.restRobeAt && band !== 'night') return;
    const max = cfg[(band === 'peak' ? 'peakRest' : band === 'night' ? 'nightRest' : 'rest') + 'MaxMinutes'] * MINUTE;
    if (s.nextOpenAt > now + max) {
      s.nextOpenAt = now + this.range('rest', band, cfg);
      this.changed();
    }
  }
  mayOpen() {
    this.reconcileRest();
    const cfg = this.settings();
    return (cfg.nightEnabled || bandAt(this.clock(), cfg) !== 'night') && this.clock() >= positive(this.state.nextOpenAt);
  }
  shouldRest({ robeAt = 0, postedAt = 0 } = {}) {
    const now = this.clock(), cfg = this.settings(), s = this.state;
    this.syncOpen();
    const band = bandAt(now, cfg);
    if (now < positive(s.hotUntil)) return { close: false, reason: 'hot_session', sessionUntil: s.hotUntil, band };
    if (s.phase === 'hot') { s.phase = 'checking'; this.changed(); }
    const postedThisSession = postedAt > 0 && postedAt <= now && positive(s.sessionOpenedAt) > 0 && postedAt >= s.sessionOpenedAt;
    const robeDueSoon = band !== 'night' && robeAt > 0 && bandAt(robeAt, cfg) !== 'night' &&
      robeAt >= now - 5 * MINUTE && robeAt - now <= cfg.keepOpenBeforeRobeMinutes * MINUTE;
    if (cfg.restAfterRobe && postedThisSession && (band !== 'night' || cfg.nightEnabled)) {
      const range = cfg.afterRobeOpenMinMinutes + ':' + cfg.afterRobeOpenMaxMinutes;
      if (s.postBatchAt !== postedAt || s.postBatchRange !== range) {
        s.postBatchAt = postedAt;
        s.postBatchRange = range;
        s.postBatchUntil = postedAt + this.draw(cfg.afterRobeOpenMinMinutes * MINUTE, cfg.afterRobeOpenMaxMinutes * MINUTE);
        this.changed();
      }
      if (robeDueSoon) return { close: false, reason: 'robe_due_soon', band };
      if (now < s.postBatchUntil) return { close: false, reason: 'post_batch_check', sessionUntil: s.postBatchUntil, band };
      const restMs = this.range('rest', band, cfg);
      return { close: true, reason: 'after_robe_rest', nextOpenAt: now + restMs, restMs, band };
    }
    // Only a confirmed post starts the cooldown-linked session. A changed or
    // out-of-window Robe schedule falls back to Virtus' independent timer.
    const usableRobe = cfg.restBeforeRobe && !cfg.restAfterRobe && postedThisSession &&
      robeAt > postedAt && robeAt - postedAt <= cfg.maxLinkedSessionMinutes * MINUTE && bandAt(robeAt, cfg) !== 'night';
    if (usableRobe && band !== 'night') {
      if (s.restRobeAt !== robeAt) {
        s.restRobeAt = robeAt;
        s.restRobeMs = this.draw(cfg.beforeRobeRestMinMinutes * MINUTE, cfg.beforeRobeRestMaxMinutes * MINUTE);
        this.changed();
      }
      const before = robeAt - s.restRobeMs;
      if (now < before || now < positive(s.hotUntil)) return { close:false, reason:'waiting_before_robe', sessionUntil:Math.max(before, positive(s.hotUntil)), band };
      // Never close immediately before an overdue/due post. Missing the rest
      // is preferable to closing and reopening the Chrome within seconds.
      if (robeAt - now < cfg.beforeRobeRestMinMinutes * MINUTE) return { close:false, reason:'robe_due_soon', band };
      return {close:true, reason:'before_robe_rest', nextOpenAt:robeAt, restMs:robeAt-now, robeAt, band};
    }
    if (robeDueSoon) return { close: false, reason: 'robe_due_soon', band };
    if ((band !== 'night' || cfg.nightEnabled) && now < Math.max(positive(s.sessionUntil), positive(s.hotUntil))) {
      return { close: false, reason: now < positive(s.hotUntil) ? 'hot_session' : 'session_active', sessionUntil: s.sessionUntil, band };
    }
    const restMs = this.range('rest', band, cfg);
    const nightStop = band === 'night' && !cfg.nightEnabled;
    const nextOpenAt = nightStop ? this.nextMorning(now, cfg) + this.draw(0, 5 * MINUTE) : now + restMs;
    return { close: true, reason: band === 'night' ? 'night_rest' : 'session_elapsed', nextOpenAt, restMs, band };
  }
  closed(decision) {
    const s = this.state, now = this.clock(), cfg = this.settings();
    this.live = false;
    s.phase = 'rest'; s.sessionOpenedAt = 0; s.sessionUntil = 0;
    s.restKind=decision.reason;
    s.lastClosedAt = now;
    s.nextOpenAt = decision.robeAt || decision.band === 'night' && !cfg.nightEnabled ? decision.nextOpenAt : now + decision.restMs;
    // Crossing the night boundary during a graceful close must not reopen at night.
    if (!cfg.nightEnabled && bandAt(now, cfg) === 'night' && decision.band !== 'night') s.nextOpenAt = this.nextMorning(now, cfg) + this.draw(0, 5 * MINUTE);
    this.changed();
  }
}
module.exports = { DEFAULTS, SessionRhythm, normalize, validate, bandAt };
