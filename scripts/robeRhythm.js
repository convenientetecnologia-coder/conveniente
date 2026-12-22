'use strict';
const { randomUUID } = require('node:crypto');
const batch = require('./robeBatchPolicy');
const OWNER = `${process.pid}:${randomUUID()}`;
const activeRounds = new Set();
const DAYS = Object.freeze(['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado']);
const DEFAULTS = Object.freeze({ ativo: true, modo_leve_ativo: true, modo_leve_dias_semana: Object.freeze(['domingo']),
  modo_leve_chance_dias_normais: 15, pular_disparo_ativo: true, pular_disparo_chance: 10,
  dayoff_ativo: true, dayoff_chance: 4, dayoff_min_minutos: 1200, dayoff_max_minutos: 1440 });
const weekdayFormat = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Sao_Paulo', weekday: 'short' });
const localTimeFormat = new Intl.DateTimeFormat('pt-BR', { timeZone:'America/Sao_Paulo',dateStyle:'short',timeStyle:'long',hourCycle:'h23' });
const weekday = now => DAYS[['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].indexOf(weekdayFormat.format(now))];
const canonicalDay = value => DAYS.find(day => day.normalize('NFD').replace(/\p{M}/gu,'') === String(value).toLowerCase().normalize('NFD').replace(/\p{M}/gu,'').replace(/-feira$/, ''));
const int = (v, fallback, min, max) => Number.isSafeInteger(v) ? Math.max(min, Math.min(max, v)) : fallback;
function settings(robe = {}) {
  const r = robe.config_ritmo || {}, n = {};
  for (const key of ['ativo','modo_leve_ativo','pular_disparo_ativo','dayoff_ativo']) n[key] = typeof r[key] === 'boolean' ? r[key] : DEFAULTS[key];
  for (const key of ['modo_leve_chance_dias_normais','pular_disparo_chance','dayoff_chance']) n[key] = int(r[key],DEFAULTS[key],0,100);
  n.modo_leve_dias_semana = Array.isArray(r.modo_leve_dias_semana) ? [...new Set(r.modo_leve_dias_semana.map(canonicalDay).filter(Boolean))] : [...DEFAULTS.modo_leve_dias_semana];
  n.dayoff_min_minutos = int(r.dayoff_min_minutos,DEFAULTS.dayoff_min_minutos,1,1440);
  n.dayoff_max_minutos = Math.max(n.dayoff_min_minutos,int(r.dayoff_max_minutos,DEFAULTS.dayoff_max_minutos,1,1440));
  return n;
}
function validationErrors(raw, existing = {}) {
  if (raw === undefined) return [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return ['robe.config_ritmo_invalido'];
  const r = { ...DEFAULTS, ...existing, ...raw }, errors = [];
  for (const key of Object.keys(raw)) if (!Object.hasOwn(DEFAULTS,key)) errors.push(`robe.config_ritmo.${key}_desconhecido`);
  for (const key of ['ativo','modo_leve_ativo','pular_disparo_ativo','dayoff_ativo']) if (typeof r[key] !== 'boolean') errors.push(`robe.config_ritmo.${key}_invalido`);
  for (const key of ['modo_leve_chance_dias_normais','pular_disparo_chance','dayoff_chance','dayoff_min_minutos','dayoff_max_minutos']) {
    const percent = key.includes('chance');
    if (!Number.isSafeInteger(r[key]) || r[key] < (percent ? 0 : 1) || r[key] > (percent ? 100 : 1440)) errors.push(`robe.config_ritmo.${key}_invalido`);
  }
  if (r.dayoff_min_minutos > r.dayoff_max_minutos) errors.push('robe.config_ritmo.dayoff_ordem_invalida');
  if (!Array.isArray(r.modo_leve_dias_semana) || r.modo_leve_dias_semana.length > 7 ||
      r.modo_leve_dias_semana.some(day => typeof day !== 'string' || !canonicalDay(day)) ||
      new Set(r.modo_leve_dias_semana.map(canonicalDay)).size !== r.modo_leve_dias_semana.length) errors.push('robe.config_ritmo.modo_leve_dias_semana_invalido');
  return errors;
}
const draw = (min,max,random) => min + Math.floor(random() * (max-min+1));
const wins = (chance,random) => draw(1,100,random) <= chance;
function nextCooldown(robe, now, random = Math.random) {
  const r = settings(robe), min = Number(robe.cooldownMinMinutes) || 150, max = Math.max(min,Number(robe.cooldownMaxMinutes) || 250);
  const baseMinutes = draw(min,max,random), day = weekday(now);
  const light = r.ativo && r.modo_leve_ativo && (r.modo_leve_dias_semana.includes(day) || wins(r.modo_leve_chance_dias_normais,random));
  return { baseMinutes, minutes: baseMinutes * (light ? 2 : 1), light, day, nextAt: now + baseMinutes * (light ? 2 : 1) * 60000 };
}
function held(manifest, now) {
  if (!manifest) return 'manifest_unavailable';
  if (require('./robeRateLimit').until(manifest,now)) return 'rate_limited';
  if (require('./marketplaceIdentityState').holdUntil(manifest,now) > now) return 'identity_review_24h';
  return require('./accountSecurityGate').fromFlags(manifest.accountFlags || {});
}
function ownsCooldown(manifest) {
  const event = manifest?.robeRhythm?.lastEvent;
  return event?.step==='robe_rhythm_next' && event.nextAt>0 && event.nextAt===Number(manifest.robeCooldownUntil);
}
function event(path, next, now, extra = {}) {
  const labels = { normal:'Postagem Normal', light:'Postagem Leve', outside:'Reset Fora da Janela', skip:'Pulo de rodada', dayoff:'Day-Off', recovery:'Recuperação de rodada interrompida' };
  return { step:'robe_rhythm_next', path, label:path==='skip'?`Pulo ${extra.chancePercent}%`:labels[path], at:now, nextAt:next.nextAt,
    proximo_disparo_em:next.nextAt, nextAtIso:new Date(next.nextAt).toISOString(),nextAtLocal:localTimeFormat.format(next.nextAt),timeZone:'America/Sao_Paulo', proxima_rodada_leve:next.light, ...extra };
}
function createRhythm({ store: suppliedStore, clock = Date.now, random = Math.random, owner = OWNER, id = randomUUID,
  onEvent = (account,row) => require('./stepLog').appendJSONL(account,'robe',row) } = {}) {
  const store = () => suppliedStore || require('./manifestStore');
  function peek(m,robe,now,{outsideOnly=false}={}) {
    if (outsideOnly && batch.windowOpen(robe,now)) return { action:'unchanged' };
    const blocked = held(m,now);
    if (blocked) return { action:'held',reason:blocked };
    if (Number(m.robeCooldownUntil)>now || Number(m.robeCooldownRemainingMs)>0) return { action:'wait',nextAt:Number(m.robeCooldownUntil)||0 };
    const round = m.robeRhythm?.round;
    if (round?.state==='paused') return null;
    if (round?.state==='running') return round.owner===owner && activeRounds.has(`${owner}:${round.id}`) ? { action:'busy' } : null;
    if (!batch.windowOpen(robe,now)) return null;
    if (round?.state==='ready' && round.dueAt===(Number(m.robeCooldownUntil)||0) && Number.isSafeInteger(round.count) && round.count>=1 && round.count<=batch.MAX_BATCH_SIZE) {
      return { action:'post',roundId:round.id,count:round.count,baseCount:round.baseCount,light:round.light,reused:true };
    }
    return outsideOnly ? { action:'unchanged' } : null;
  }
  function saveNext(m,next,path,now,extra={}) {
    const actual = Math.max(next.nextAt, Number(m.robeCooldownUntil)||0, require('./marketplaceIdentityState').holdUntil(m,now));
    m.robeCooldownUntil = actual; m.robeCooldownRemainingMs = 0;
    const row = event(path,{...next,nextAt:actual},now,{ day:next.day || weekday(now),baseMinutes:next.baseMinutes,minutes:next.minutes,...extra });
    m.robeRhythm = { version:1, revision:id(), proxima_rodada_leve:next.light, round:null,
      lastCompletedRoundId:extra.roundId || m.robeRhythm?.lastCompletedRoundId || null, lastEvent:row };
    delete m.robeAwaitingEnqueue; delete m.robeAwaitingEnqueueAt; delete m.robeAwaitingEnqueueReason;
    return { action:path,changed:true,nextAt:actual,until:actual,light:next.light,delayMs:actual-now,row };
  }
  async function mutate(account,patch) {
    let result,revision;
    const saved = await store().update(account,m => {
      result=patch(m,clock());
      if(result?.changed) revision=m.robeRhythm.revision;
      return m;
    });
    if(revision && saved?.robeRhythm?.revision!==revision) throw Error('robe_rhythm_persistence_unconfirmed');
    if(revision && result.nextAt && (saved.robeCooldownUntil!==result.nextAt || saved.robeRhythm.proxima_rodada_leve!==result.light)) throw Error('robe_rhythm_deadline_persistence_unconfirmed');
    if(revision && result.roundId && saved.robeRhythm.round?.id!==result.roundId) throw Error('robe_rhythm_round_persistence_unconfirmed');
    if(result?.changed) { try { onEvent(account,result.row); } catch {} }
    return result;
  }
  async function admit(account,robe,{outsideOnly=false}={}) {
    const initial = peek(await store().read(account),robe,clock(),{outsideOnly});
    if(initial) return initial;
    return mutate(account,(m,now)=>{
      const again=peek(m,robe,now,{outsideOnly}); if(again)return again;
      const r=settings(robe), prior=m.robeRhythm?.round;
      if(prior?.state==='running') return saveNext(m,nextCooldown(robe,now,random),'recovery',now,{roundId:prior.id});
      if(prior?.state==='paused')return saveNext(m,nextCooldown(robe,now,random),'recovery',now,{roundId:prior.id,discardedCount:prior.remaining||0,reason:'legacy_partial_balance_discarded'});
      if(!batch.windowOpen(robe,now)) return saveNext(m,nextCooldown(robe,now,random),'outside',now);
      if(r.ativo && r.dayoff_ativo && wins(r.dayoff_chance,random)) {
        const minutes=draw(r.dayoff_min_minutos,r.dayoff_max_minutos,random);
        return saveNext(m,{nextAt:now+minutes*60000,light:false,minutes},'dayoff',now,{chancePercent:r.dayoff_chance});
      }
      if(r.ativo && r.pular_disparo_ativo && wins(r.pular_disparo_chance,random)) return saveNext(m,nextCooldown(robe,now,random),'skip',now,{chancePercent:r.pular_disparo_chance});
      const baseCount=batch.drawCount(robe,random),light=r.ativo&&r.modo_leve_ativo&&m.robeRhythm?.proxima_rodada_leve===true;
      const round={id:id(),state:'ready',dueAt:Number(m.robeCooldownUntil)||0,baseCount,count:light?Math.max(1,Math.floor(baseCount/2)):baseCount,light,at:now};
      const row={step:'robe_rhythm_decision',path:light?'light':'normal',label:light?'Postagem Leve':'Postagem Normal',roundId:round.id,baseCount,count:round.count,at:now};
      m.robeRhythm={...m.robeRhythm,version:1,revision:id(),proxima_rodada_leve:!!m.robeRhythm?.proxima_rodada_leve,round,lastEvent:row};
      return {action:'post',changed:true,roundId:round.id,count:round.count,baseCount,light,row};
    });
  }
  async function begin(account,roundId) {
    const key = `${owner}:${roundId}`;
    if(activeRounds.has(key)) return {action:'busy',changed:false};
    activeRounds.add(key);
    try { const result = await mutate(account,(m,now)=>{
      const round=m.robeRhythm?.round;
      if(round?.id!==roundId || round.state!=='ready') return {action:'busy',changed:false};
      if(round.state==='ready'){round.completedCount=0;round.remaining=round.count;}
      round.state='running';round.owner=owner;round.startedAt=now;m.robeRhythm.revision=id();
      return {action:'started',changed:true,roundId,row:{step:'robe_rhythm_started',roundId,count:round.count,light:round.light,at:now}};
    });
    if(result.action!=='started') activeRounds.delete(key);
    return result;
    } catch(error) { activeRounds.delete(key); throw error; }
  }
  async function complete(account,roundId,robe,details={}) {
    try { return await mutate(account,(m,now)=>{
      const round=m.robeRhythm?.round;
      if(round?.id!==roundId || round.state!=='running' || round.owner!==owner) return {action:'unchanged',changed:false};
      return saveNext(m,nextCooldown(robe,now,random),round.light?'light':'normal',now,{...details,roundId,baseCount:round.baseCount,count:round.count});
    }); } finally { activeRounds.delete(`${owner}:${roundId}`); }
  }
  async function reconcileDisabled(account,robe){
    const cfg=settings(robe);
    const eligible=(m,now)=>{
      const state=m?.robeRhythm,last=state?.lastEvent;
      if(!m||held(m,now)||state?.round?.state==='running'||state?.round?.state==='paused')return false;
      if(state?.round?.state==='ready')return state.round.light===true&&(!cfg.ativo||!cfg.modo_leve_ativo);
      if(!ownsCooldown(m))return false;
      return (last.path==='dayoff'&&(!cfg.ativo||!cfg.dayoff_ativo))||
        (state.proxima_rodada_leve===true&&(!cfg.ativo||!cfg.modo_leve_ativo));
    };
    if(!eligible(await store().read(account),clock()))return {action:'unchanged',changed:false};
    return mutate(account,(m,now)=>{
      if(!eligible(m,now))return {action:'unchanged',changed:false};
      if(m.robeRhythm.round?.state==='ready'){
        const round=m.robeRhythm.round;round.light=false;round.count=round.baseCount;
        m.robeRhythm.proxima_rodada_leve=false;m.robeRhythm.revision=id();
        const row={...m.robeRhythm.lastEvent,path:'normal',label:'Postagem Normal',light:false,count:round.count,
          reason:'optional_rhythm_disabled',at:now};m.robeRhythm.lastEvent=row;
        return {action:'post',changed:true,roundId:round.id,count:round.count,baseCount:round.baseCount,light:false,row};
      }
      const previous=m.robeRhythm.lastEvent;
      const normal=nextCooldown({...robe,config_ritmo:{...robe.config_ritmo,ativo:false}},now,random);
      const baseMinutes=previous.path==='dayoff'?normal.baseMinutes:(Number(previous.baseMinutes)||normal.baseMinutes);
      const nextAt=Math.max(now,(Number(previous.at)||now)+baseMinutes*60000);
      m.robeCooldownUntil=nextAt;m.robeCooldownRemainingMs=0;
      const row=event('normal',{nextAt,light:false},now,{minutes:Math.ceil((nextAt-now)/60000),baseMinutes,
        reason:'optional_rhythm_disabled',previousPath:previous.path,previousNextAt:previous.nextAt});
      m.robeRhythm={...m.robeRhythm,revision:id(),proxima_rodada_leve:false,lastEvent:row};
      return {action:'normal',changed:true,nextAt,until:nextAt,light:false,row};
    });
  }
  async function checkpoint(account,roundId,completedCount) {
    return mutate(account,(m,now)=>{
      const round=m.robeRhythm?.round;
      if(round?.id!==roundId||round.state!=='running'||round.owner!==owner)throw Error('robe_batch_checkpoint_owner_changed');
      if(!Number.isSafeInteger(completedCount)||completedCount<round.completedCount||completedCount>round.count)throw Error('robe_batch_checkpoint_invalid');
      round.completedCount=completedCount;round.remaining=round.count-completedCount;m.robeRhythm.revision=id();
      return {action:'checkpoint',changed:true,roundId,row:{step:'robe_batch_checkpoint',roundId,completedCount,remaining:round.remaining,at:now}};
    });
  }
  async function pause(account,roundId,details={}) {
    try{return await mutate(account,(m,now)=>{
      const round=m.robeRhythm?.round;
      if(round?.id!==roundId||round.state!=='running'||round.owner!==owner||!(round.remaining>0))throw Error('robe_batch_pause_invalid');
      round.state='paused';round.pausedAt=now;round.pauseReason=String(details.reason||'customer_message_pending');
      delete round.owner;m.robeRhythm.revision=id();
      return {action:'paused',changed:true,roundId,remaining:round.remaining,row:{step:'robe_batch_paused',roundId,completedCount:round.completedCount,remaining:round.remaining,reason:round.pauseReason,at:now}};
    });}finally{activeRounds.delete(`${owner}:${roundId}`);}
  }
  return { admit,begin,complete,checkpoint,pause,reconcileDisabled,outside:(account,robe)=>admit(account,robe,{outsideOnly:true}) };
}
const runtime=createRhythm();
const instance=options=>options?createRhythm(options):runtime;
module.exports={DEFAULTS,DAYS,weekday,settings,validationErrors,nextCooldown,ownsCooldown,createRhythm,
  admit:(a,c,o)=>instance(o).admit(a,c),outside:(a,c,o)=>instance(o).outside(a,c),
  begin:(a,id,o)=>instance(o).begin(a,id),complete:(a,id,c,details,o)=>instance(o).complete(a,id,c,details),
  checkpoint:(a,id,n,o)=>instance(o).checkpoint(a,id,n),pause:(a,id,details,o)=>instance(o).pause(a,id,details)};
module.exports.reconcileDisabled=(a,c,o)=>instance(o).reconcileDisabled(a,c);
