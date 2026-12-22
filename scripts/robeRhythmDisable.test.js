'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),rhythm=require('./robeRhythm');
const now=Date.parse('2026-12-22T15:35:00-03:00');
const cfg={cooldownMinMinutes:150,cooldownMaxMinutes:300,config_ritmo:{ativo:false,modo_leve_ativo:false,dayoff_ativo:false,pular_disparo_ativo:false}};
function fixture(m){let writes=0;const store={read:async()=>structuredClone(m),update:async(_a,f)=>{m=f(structuredClone(m));writes++;return structuredClone(m);}};return {service:rhythm.createRhythm({store,clock:()=>now,random:()=>0,onEvent(){}}),get manifest(){return m},get writes(){return writes}};}
function held(path,{at=now-4*3600000,minutes=500,baseMinutes=250,light=true,...other}={}){const nextAt=at+minutes*60000;return {robeCooldownUntil:nextAt,robeCooldownRemainingMs:0,robeRhythm:{version:1,revision:'old',proxima_rodada_leve:light,round:null,lastEvent:{step:'robe_rhythm_next',path,at,nextAt,minutes,baseMinutes,proxima_rodada_leve:light}},...other};}
test('disabling light restores the original undoubled deadline once, without releasing it early',async()=>{
 const f=fixture(held('light'));await f.service.reconcileDisabled('a',cfg);assert.equal(f.manifest.robeCooldownUntil,now+10*60000);assert.equal(f.manifest.robeRhythm.proxima_rodada_leve,false);
 const writes=f.writes;await f.service.reconcileDisabled('a',cfg);assert.equal(f.writes,writes);
});
test('a disabled day off that has already exceeded an ordinary cooldown becomes due, not another 24 hours',async()=>{
 const f=fixture(held('dayoff',{at:now-20*3600000,minutes:1440,light:false}));await f.service.reconcileDisabled('a',cfg);assert.equal(f.manifest.robeCooldownUntil,now);assert.equal(f.manifest.robeRhythm.lastEvent.path,'normal');
});
test('new-account holds, security holds, normal cooldowns and live batches are preserved',async()=>{
 const cases=[{robeCooldownUntil:now+24*3600000,robePauseReason:'new_account'},held('normal',{light:false}),held('dayoff',{accountFlags:{banned:true}}),held('dayoff',{robeRateLimitedUntil:now+3600000}),held('light')];
 cases.at(-1).robeRhythm.round={id:'live',state:'running',owner:'worker'};
 for(const m of cases){const f=fixture(m);await f.service.reconcileDisabled('a',cfg);assert.deepEqual(f.manifest,m);assert.equal(f.writes,0);}
});
test('a queued light round is restored to its full count before it starts',async()=>{
 const m=held('light');m.robeRhythm.round={id:'queued',state:'ready',baseCount:11,count:5,light:true};
 const f=fixture(m);const r=await f.service.reconcileDisabled('a',cfg);
 assert.equal(r.count,11);assert.equal(f.manifest.robeRhythm.round.light,false);assert.equal(f.manifest.robeRhythm.round.id,'queued');
});
