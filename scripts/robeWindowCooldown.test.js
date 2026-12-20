'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const windowCooldown=require('./robeWindowCooldown');
const config={cooldownMinMinutes:150,cooldownMaxMinutes:250,postingWindow:{enabled:true,startMinute:420,endMinute:1380},config_ritmo:{ativo:false}};
const at=time=>Date.parse('2026-12-20T'+time+'-03:00');
function fixture(initial={robeCooldownUntil:0}){
 let manifest=structuredClone(initial),chain=Promise.resolve(),writes=0;
 const store={read:async()=>structuredClone(manifest),update:(_account,patch)=>{
  const job=chain.then(()=>{writes++;manifest=patch(structuredClone(manifest));return structuredClone(manifest);});chain=job.catch(()=>{});return job;
 }};
 return{store,get manifest(){return manifest},get writes(){return writes}};
}
test('23:10 and 06:59 expirations roll a fresh 150..250 minutes; polling and 07:00 do not shorten it',async()=>{
 for(const [time,random,minutes] of [['23:10:00',0,150],['06:59:00',0,150],['06:59:00',.999999,250]]){
  const f=fixture(),now=at(time);
  const result=await windowCooldown.reschedule('a',{config,store:f.store,clock:()=>now,random:()=>random});
  assert.equal(result.changed,true);assert.equal(result.until,now+minutes*60000);
  for(let tick=1;tick<=5;tick++)assert.equal((await windowCooldown.reschedule('a',{config,store:f.store,clock:()=>now+tick*1000})).changed,false);
  assert.equal(f.writes,1);assert.equal(f.manifest.robeCooldownUntil,result.until);
 }
});
test('a night can expire repeatedly, but it never queues or moves all accounts to 07:00',async()=>{
 const f=fixture();let now=at('23:10:00'),changes=0;
 for(let i=0;i<4;i++){
  const r=await windowCooldown.reschedule('a',{config,store:f.store,clock:()=>now,random:()=>0});
  assert.equal(r.changed,true);now=r.until;changes++;
 }
 assert.equal(new Date(now).toISOString(),'2026-12-21T12:10:00.000Z');
 assert.equal((await windowCooldown.reschedule('a',{config,store:f.store,clock:()=>now})).changed,false);
 assert.equal(f.writes,changes);
});
test('inside the window, disabled/24-hour windows, future timers and paused remaining time never reroll',async()=>{
 for(const [cfg,time,manifest] of [
  [config,'07:00:00',{}],[config,'22:59:59',{}],
  [{...config,postingWindow:{enabled:false}},'06:59:00',{}],
  [config,'06:59:00',{robeCooldownUntil:at('10:00:00')}],
  [config,'06:59:00',{robeCooldownRemainingMs:60000}]
 ]){
  const f=fixture(manifest);assert.equal((await windowCooldown.reschedule('a',{config:cfg,store:f.store,clock:()=>at(time)})).changed,false);assert.equal(f.writes,0);
 }
 const f=fixture();await windowCooldown.reschedule('a',{config,store:f.store,clock:()=>at('06:59:00'),random:()=>0});
 assert.equal((await windowCooldown.reschedule('a',{config,store:f.store,clock:()=>at('07:00:00')})).changed,false);
 assert.equal(f.manifest.robeCooldownUntil,at('09:29:00'));
});
test('concurrent ticks reroll only once under the account lock and remove obsolete awaiting-queue markers',async()=>{
 const f=fixture({robeCooldownUntil:0,robeAwaitingEnqueue:true,robeAwaitingEnqueueAt:1});let draws=0;
 const results=await Promise.all(Array.from({length:8},()=>windowCooldown.reschedule('a',{config,store:f.store,clock:()=>at('06:59:00'),random:()=>{draws++;return .5;}})));
 assert.equal(results.filter(r=>r.changed).length,1);assert.equal(draws,1);assert.equal(f.manifest.robeAwaitingEnqueue,undefined);
 assert.equal(f.manifest.robeCooldownUntil,at('06:59:00')+200*60000);
});
test('security/quarantine holds and failed persistence are never reported as a saved random cooldown',async()=>{
 const now=at('06:59:00');
 for(const manifest of [{robeRateLimitedUntil:now+60000},{accountFlags:{banned:true}},{robeCooldownUntil:now+86400000}]){
  const f=fixture(manifest);assert.equal((await windowCooldown.reschedule('a',{config,store:f.store,clock:()=>now})).changed,false);assert.equal(f.writes,0);
 }
 await assert.rejects(windowCooldown.reschedule('a',{config,store:{read:async()=>({}),update:async(_a,patch)=>{patch({});return undefined;}},clock:()=>now}),/persistence_unconfirmed/);
});
test('actual worker handler rearms the persisted deadline, skips an active batch, and supports a not-yet-started queue turn',async()=>{
 const source=fs.readFileSync(require.resolve('./worker'),'utf8');
 const code=source.slice(source.indexOf('async function restartExpiredRobeCooldownOutsideWindow('),source.indexOf('async function robeIsAutoEnqueueEligible('));
 const f=fixture(),rows=[],meta=[],now=at('06:59:00');let active=false;
 const handler=vm.runInNewContext(code+';restartExpiredRobeCooldownOutsideWindow',{
  Date:{now:()=>now},readDesiredHumanHoldFlag:()=>false,robeQueue:{isActive:()=>active},robeMeta:{},
  getRuntimeServerConfig:()=>({robe:config}),normalizeCooldown:async()=>0,manifestStore:f.store,robeUpdateMeta:(_name,row)=>meta.push(row),provisionAudit:{append:row=>rows.push(row)},
  require:name=>{assert.equal(name,'./robeWindowCooldown');return{reschedule:(name,options)=>windowCooldown.reschedule(name,{...options,clock:()=>now,random:()=>0})};}
 });
 active=true;await handler('a');assert.equal(f.writes,0);
 await handler('a',{beforeStart:true});assert.equal(f.manifest.robeCooldownUntil,at('09:29:00'));
 assert.equal(meta[0].cooldownSec,150*60);assert.equal(meta[0].emFila,false);
 assert.equal(rows[0].event,'robe_cooldown_rerolled_outside_window');
});

test('all three production window guards reschedule before returning, while 24h passes through',async()=>{
 const source=fs.readFileSync(require.resolve('./worker'),'utf8');
 for(const name of ['robeIsAutoEnqueueEligible','startRobeDynamic','robeQueuedCycle']){
  const a=source.indexOf('async function '+name+'('),body=source.indexOf('\n  if (!require',a),b=source.indexOf('\n  }',body)+4;
  assert(a>0&&body>a&&b>body);
  const checks=source.slice(body,b);let closed=true,calls=0;
  const gate=vm.runInNewContext('(async function(nome){'+checks+';return {passed:true};})',{
   require:()=>({windowOpen:()=>!closed}),getRuntimeServerConfig:()=>({robe:config}),
   restartExpiredRobeCooldownOutsideWindow:async()=>{calls++;},robeUpdateMeta(){}
  });
  await gate('a');assert.equal(calls,1,name);
  closed=false;assert.equal((await gate('a')).passed,true);assert.equal(calls,1,name);
 }
});
