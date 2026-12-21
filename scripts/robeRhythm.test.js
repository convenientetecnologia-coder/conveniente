'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const rhythm=require('./robeRhythm');
const SAT=Date.parse('2026-12-19T12:00:00-03:00'),SUN=Date.parse('2026-12-20T12:00:00-03:00');
const robe=(extra={})=>({cooldownMinMinutes:150,cooldownMaxMinutes:250,postsPerBatchMin:3,postsPerBatchMax:10,
 postingWindow:{enabled:true,startMinute:420,endMinute:1380},...extra,
 config_ritmo:{...rhythm.DEFAULTS,...extra.config_ritmo}});
function fixture({initial={},now=SAT,values=[],owner='boot-a'}={}){
 const rows=new Map(Object.entries(initial)),events=[];let chain=Promise.resolve(),draws=0,writes=0,clock=now;
 const store={read:async name=>structuredClone(rows.get(name)||null),update:(name,patch)=>{
  const next=chain.then(()=>{writes++;const m=patch(structuredClone(rows.get(name)||{}));rows.set(name,m);return structuredClone(m);});chain=next.catch(()=>{});return next;
 }};
 const random=()=>{draws++;assert(values.length,'unexpected random draw');return values.shift();};
 const service=(who=owner)=>rhythm.createRhythm({store,owner:who,clock:()=>clock,random,onEvent:(name,row)=>events.push({name,...row})});
 return {store,events,rows,service:service(),restart:service,set time(t){clock=t},get draws(){return draws},get writes(){return writes}};
}
const account=(extra={})=>({robeCooldownUntil:0,robeCooldownRemainingMs:0,accountFlags:{},...extra});
test('weekday uses São Paulo midnight, not the UTC day',()=>{
 assert.equal(rhythm.weekday(Date.parse('2026-12-20T02:59:59Z')),'sábado');
 assert.equal(rhythm.weekday(Date.parse('2026-12-20T03:00:00Z')),'domingo');
});
test('outside the window skips both silence roulettes and plans a doubled Sunday cooldown',async()=>{
 const now=Date.parse('2026-12-20T06:59:00-03:00');
 const f=fixture({initial:{a:account()},now,values:[0]});
 const r=await f.service.admit('a',robe());assert.equal(r.action,'outside');assert.equal(r.nextAt,now+300*60000);
 assert.equal(f.rows.get('a').robeRhythm.proxima_rodada_leve,true);assert.equal(f.draws,1);
 assert.equal(f.events[0].label,'Reset Fora da Janela');assert.equal(f.events[0].nextAtIso,new Date(r.nextAt).toISOString());
});
test('Day-Off comes first on every day, uses 20..24h and clears the saved light flag',async()=>{
 for(const now of [SAT,SUN]){
  const f=fixture({initial:{a:account({robeRhythm:{proxima_rodada_leve:true}})},now,values:[.03,.999999]});
  const r=await f.service.admit('a',robe());assert.equal(r.action,'dayoff');assert.equal(r.nextAt,now+1440*60000);
  assert.equal(f.rows.get('a').robeRhythm.proxima_rodada_leve,false);assert.equal(f.draws,2);
  await f.restart('boot-b').admit('a',robe());assert.equal(f.draws,2);assert.equal(f.events.length,1);
 }
});
test('after missing Day-Off a successful skip goes to step 4, including the light-mode draw',async()=>{
 const f=fixture({initial:{a:account()},values:[.5,.09,0,.14]});
 const r=await f.service.admit('a',robe());assert.equal(r.action,'skip');assert.equal(r.nextAt,SAT+300*60000);
 assert.equal(r.light,true);assert.equal(f.draws,4);assert.equal(f.events[0].chancePercent,10);
});
test('saved light flag halves the chosen base, rounds down and never publishes zero',async()=>{
 for(const [base,expected]of [[3,1],[5,2],[10,5],[1,1]]){
  const f=fixture({initial:{a:account({robeRhythm:{proxima_rodada_leve:true}})},values:[0]});
  const cfg=robe({postsPerBatchMin:base,postsPerBatchMax:base,config_ritmo:{dayoff_ativo:false,pular_disparo_ativo:false}});
  const r=await f.service.admit('a',cfg);assert.equal(r.action,'post');assert.equal(r.baseCount,base);assert.equal(r.count,expected);
 }
});
test('ordinary-day light chance is exactly 15 out of 100 and selected weekdays do not draw that roulette',()=>{
 let light=0;
 for(let n=0;n<100;n++){let draw=0;const r=rhythm.nextCooldown(robe(),SAT,()=>draw++ ? (n+.5)/100 : 0);if(r.light)light++;}
 assert.equal(light,15);let calls=0;assert.equal(rhythm.nextCooldown(robe(),SUN,()=>{calls++;return 0}).light,true);assert.equal(calls,1);
});
test('master and individual switches disable their rules without changing the posting window',async()=>{
 for(const flags of [{ativo:false},{modo_leve_ativo:false,dayoff_ativo:false,pular_disparo_ativo:false}]){
  const f=fixture({initial:{a:account({robeRhythm:{proxima_rodada_leve:true}})},values:[.9999,0]});
  const cfg=robe({config_ritmo:flags}),r=await f.service.admit('a',cfg);assert.equal(r.count,10);assert.equal(r.light,false);assert.equal(f.draws,1);
  await f.service.begin('a',r.roundId);await f.service.complete('a',r.roundId,cfg);
  assert.equal(f.rows.get('a').robeCooldownUntil,SAT+150*60000);assert.equal(f.rows.get('a').robeRhythm.proxima_rodada_leve,false);
 }
});
test('a 24h posting window still runs Day-Off/skip and never invokes outside-window reset',async()=>{
 const now=Date.parse('2026-12-19T02:00:00-03:00'),f=fixture({initial:{a:account()},now,values:[0,0]});
 const r=await f.service.admit('a',robe({postingWindow:{enabled:false}}));assert.equal(r.action,'dayoff');assert.equal(r.nextAt,now+1200*60000);
});
test('future timers, held accounts and missing manifests do not consume any random draw',async()=>{
 const initial={a:account({robeCooldownUntil:SAT+1}),b:account({robeRateLimitedUntil:SAT+60000}),c:account({accountFlags:{banned:true}}),d:account({robeCooldownRemainingMs:10})};
 const f=fixture({initial});for(const name of ['a','b','c','d','missing'])assert.notEqual((await f.service.admit(name,robe())).action,'post');
 assert.equal(f.draws,0);assert.equal(f.writes,0);
});
test('concurrent ticks reserve one decision; queue wait and restart reuse it without rerolling',async()=>{
 const f=fixture({initial:{a:account()},values:[.5,.5,.9999]});
 const results=await Promise.all(Array.from({length:8},()=>f.service.admit('a',robe())));
 assert.equal(new Set(results.map(r=>r.roundId)).size,1);assert.equal(f.draws,3);assert.equal(f.events.length,1);
 const again=await f.restart('boot-b').admit('a',robe());assert.equal(again.count,10);assert.equal(again.reused,true);assert.equal(f.draws,3);
});
test('finish draws the next cooldown once and preserves the next light flag across restart and weekday change',async()=>{
 const cfg=robe({config_ritmo:{dayoff_ativo:false,pular_disparo_ativo:false}});
 const f=fixture({initial:{a:account()},values:[0,0,.14,.9999]});
 const first=await f.service.admit('a',cfg);await f.service.begin('a',first.roundId);
 const next=await f.service.complete('a',first.roundId,cfg,{publishedCount:3});assert.equal(next.nextAt,SAT+300*60000);
 const duplicate=await f.service.complete('a',first.roundId,cfg);assert.equal(duplicate.changed,false);assert.equal(f.draws,3);
 f.time=SUN;const second=await f.restart('boot-b').admit('a',cfg);assert.equal(second.baseCount,10);assert.equal(second.count,5);assert.equal(second.light,true);
});
test('running round is never executed twice: own boot is busy, another boot recovers to a new cooldown',async()=>{
 const cfg=robe({config_ritmo:{ativo:false}}),f=fixture({initial:{a:account()},values:[0,0]});
 const r=await f.service.admit('a',cfg);await f.service.begin('a',r.roundId);
 assert.equal((await f.service.admit('a',cfg)).action,'busy');
 const recovered=await f.restart('boot-b').admit('a',cfg);assert.equal(recovered.action,'recovery');assert.equal(recovered.nextAt,SAT+150*60000);
 assert.equal((await f.service.complete('a',r.roundId,cfg)).changed,false);assert.equal(f.draws,2);
});
test('two accounts have independent state; finishing never shortens a quarantine installed during publication',async()=>{
 const cfg=robe({config_ritmo:{ativo:false}}),f=fixture({initial:{a:account(),b:account()},values:[0,.9999,0]});
 const a=await f.service.admit('a',cfg),b=await f.service.admit('b',cfg);assert.equal(a.count,3);assert.equal(b.count,10);
 await f.service.begin('a',a.roundId);f.rows.get('a').robeCooldownUntil=SAT+24*3600000;
 const done=await f.service.complete('a',a.roundId,cfg);assert.equal(done.nextAt,SAT+24*3600000);assert.equal(f.rows.get('b').robeCooldownUntil,0);
});
test('storage failure cannot be reported as a saved Day-Off',async()=>{
 const service=rhythm.createRhythm({clock:()=>SAT,random:()=>0,store:{read:async()=>account(),update:async(_a,patch)=>{patch(account());return undefined;}}});
 await assert.rejects(service.admit('a',robe()),/persistence_unconfirmed/);
  const partial=rhythm.createRhythm({clock:()=>SAT,random:()=>0,store:{read:async()=>account(),update:async(_a,patch)=>{const m=patch(account());return{...m,robeCooldownUntil:0};}}});
  await assert.rejects(partial.admit('a',robe()),/deadline_persistence_unconfirmed/);
});

test('failed completion persistence does not leave a healthy account busy forever in the same worker',async()=>{
 const cfg=robe({config_ritmo:{ativo:false}}),f=fixture({initial:{a:account()},values:[0,0,0]});
 const r=await f.service.admit('a',cfg);await f.service.begin('a',r.roundId);
 const update=f.store.update;f.store.update=async(name,patch)=>{patch(structuredClone(f.rows.get(name)));return undefined;};
 await assert.rejects(f.service.complete('a',r.roundId,cfg),/persistence_unconfirmed/);
 f.store.update=update;assert.equal((await f.service.admit('a',cfg)).action,'recovery');
});

test('an admission racing with begin persistence cannot mistake the current operation for an abandoned round',async()=>{
 const cfg=robe({config_ritmo:{ativo:false}}),f=fixture({initial:{a:account()},values:[0]});
 const r=await f.service.admit('a',cfg),update=f.store.update;
 let release,committed;const gate=new Promise(resolve=>release=resolve),seen=new Promise(resolve=>committed=resolve);
 f.store.update=async(name,patch)=>{const saved=await update(name,patch);if(saved.robeRhythm?.round?.state==='running'){committed();await gate;}return saved;};
 const starting=f.service.begin('a',r.roundId);await seen;
 assert.equal((await f.service.admit('a',cfg)).action,'busy');release();assert.equal((await starting).action,'started');
});
test('a paused balance survives a restart and consumes exactly the remaining confirmed slots',async()=>{
 const cfg=robe({config_ritmo:{ativo:false}}),f=fixture({initial:{a:account()},values:[.9999,0]});
 const r=await f.service.admit('a',cfg);assert.equal(r.count,10);await f.service.begin('a',r.roundId);
 await f.service.checkpoint('a',r.roundId,3);await f.service.pause('a',r.roundId);
 assert.equal(f.rows.get('a').robeCooldownUntil,0);
 const reboot=f.restart('boot-b'),remaining=await reboot.admit('a',cfg);
 assert.equal(remaining.count,7);assert.equal(remaining.completedCount,3);assert.equal(remaining.roundId,r.roundId);assert.equal(f.draws,1);
 await reboot.begin('a',r.roundId);await reboot.checkpoint('a',r.roundId,10);
 await reboot.complete('a',r.roundId,cfg);assert.equal(f.rows.get('a').robeRhythm.round,null);assert.equal(f.draws,2);
});
test('unconfirmed checkpoints and invalid pause ownership throw instead of authorizing a duplicate batch',async()=>{
 const cfg=robe({config_ritmo:{ativo:false}}),f=fixture({initial:{a:account()},values:[0]});
 const r=await f.service.admit('a',cfg);await f.service.begin('a',r.roundId);
 await assert.rejects(f.service.checkpoint('a',r.roundId,4),/checkpoint_invalid/);
 await assert.rejects(f.restart('other').checkpoint('a',r.roundId,1),/owner_changed/);
 const update=f.store.update;f.store.update=async(name,patch)=>{patch(structuredClone(f.rows.get(name)));return undefined;};
 await assert.rejects(f.service.checkpoint('a',r.roundId,1),/persistence_unconfirmed/);f.store.update=update;
 assert.equal(f.rows.get('a').robeRhythm.round.completedCount,0);
});
test('a paused batch outside the posting window keeps its balance but redraws the normal cooldown',async()=>{
 const cfg=robe({config_ritmo:{ativo:false}}),f=fixture({initial:{a:account()},values:[0,0]});
 const r=await f.service.admit('a',cfg);await f.service.begin('a',r.roundId);await f.service.checkpoint('a',r.roundId,1);await f.service.pause('a',r.roundId);
 f.time=Date.parse('2026-12-19T23:10:00-03:00');
 const outside=await f.service.outside('a',cfg);assert.equal(outside.action,'outside');
 assert.equal(f.rows.get('a').robeRhythm.round.remaining,2);assert.equal(f.rows.get('a').robeRhythm.round.state,'paused');
 f.time=Date.parse('2026-12-20T08:00:00-03:00');
 const resumed=await f.restart('boot-b').admit('a',cfg);assert.equal(resumed.count,2);assert.equal(resumed.roundId,r.roundId);
});
test('configuration validates partial updates, percentages, weekdays, and 24h Day-Off ceiling',()=>{
 for(const raw of [{dayoff_chance:0},{dayoff_chance:100},{modo_leve_dias_semana:[]},{modo_leve_dias_semana:['terça-feira','sabado']}])assert.deepEqual(rhythm.validationErrors(raw),[]);
 for(const raw of [{dayoff_chance:101},{pular_disparo_chance:-1},{modo_leve_chance_dias_normais:1.5},{dayoff_ativo:'true'},{dayoff_max_minutos:1560},{dayoff_min_minutos:1440,dayoff_max_minutos:1200},{modo_leve_dias_semana:['domingo','domingo']},{modo_leve_dias_semana:['feriado']},{typo:1},null,[]])assert(rhythm.validationErrors(raw).length,JSON.stringify(raw));
 assert.deepEqual(rhythm.settings(robe({config_ritmo:{modo_leve_dias_semana:['terça-feira','sabado']}})).modo_leve_dias_semana,['terça','sábado']);
});
