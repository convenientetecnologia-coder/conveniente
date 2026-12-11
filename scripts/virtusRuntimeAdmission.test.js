'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(require.resolve('./worker'),'utf8');
const start=source.indexOf('        if(want.active===true&&!ctrl.virtus&&!ctrl._virtusStarting');
const end=source.indexOf('        // Proxy account health belongs',start);
function tick({busy=true,runtime=null,human=false,pausedForRobe=false,robeOwner=null}={}){
 const events=[],ctrl={browser:{_robeActiveFor:robeOwner},virtus:runtime,humanControl:human,_virtusPausedForRobe:pausedForRobe};
 const run=vm.runInNewContext('(async()=>{for(const nome of ["failed-start"]){'+source.slice(start,end)+'}})()',{
  ctrl,want:{active:true},autoMode:{},isRobeBusy:()=>busy,Promise,
  startVirtusByEngine:async()=>{events.push('runtime_start');return {stop(){}}},
  require:name=>{assert.equal(name,'./carrierV2/indexClient');return {cancelPending:(nome,opts)=>{events.push({nome,...opts});return 1}}},
  provisionAudit:{append:()=>{}},logger:{error(){}}
 });
 return {run,events,ctrl};
}
test('a failed runtime yields only its posting admission still waiting for a chair',async()=>{
 const f=tick();await f.run;
 assert.deepEqual(f.events,[{nome:'failed-start',purpose:'publish',reason:'proxy_runtime_recovery_priority'}]);
 assert.equal(f.ctrl.virtus,null);
 const next=tick({busy:false});await next.run;await new Promise(setImmediate);
 assert.deepEqual(next.events,['runtime_start']);
});
test('existing runtime and human control do not yield a posting or start another runtime',async()=>{
 for(const options of [{runtime:{}},{human:true}]){const f=tick(options);await f.run;assert.deepEqual(f.events,[])}
});

test('the intentional pause of a running Virtus never cancels its current Robe admission',async()=>{
 const f=tick({pausedForRobe:true,robeOwner:'failed-start'});await f.run;
 assert.deepEqual(f.events,[]);assert.equal(f.ctrl.virtus,null);
});

test('a stale pause marker without this account owning the Robe does not hide runtime failure',async()=>{
 for(const options of [{pausedForRobe:true},{pausedForRobe:true,robeOwner:'another-account'}]){
  const f=tick(options);await f.run;assert.equal(f.events.length,1);assert.equal(f.events[0].reason,'proxy_runtime_recovery_priority');
 }
});

test('Robe pause distinguishes a stopped runner from an absent or rejected runtime',async()=>{
 const helpers=source.slice(source.indexOf('async function _stopVirtusRunnerMaybePromise'),source.indexOf('/**',source.indexOf('async function pauseVirtusForRobe')));
 const pause=vm.runInNewContext(helpers+';pauseVirtusForRobe');
 let stops=0;const live={virtus:Promise.resolve({stop:async()=>{stops++}})};
 assert.equal(await pause(live),true);assert.equal(stops,1);assert.equal(live.virtus,null);assert.equal(live._virtusPausedForRobe,true);
 for(const runtime of [null,Promise.reject(Error('startup_failed'))]){
  const ctrl={virtus:runtime,_virtusPausedForRobe:true};assert.equal(await pause(ctrl),false);assert.equal(ctrl.virtus,null);assert.notEqual(ctrl._virtusPausedForRobe,true);
 }
 const calls=source.match(/if \(await pauseVirtusForRobe\(ctrl\)\) virtusWasRunning = true;/g)||[];
 assert.equal(calls.length,2,'automatic and manual Robe must share pause ownership');
 assert.equal((source.match(/delete ctrl\._virtusPausedForRobe;/g)||[]).length,3,'both Robe finally paths release pause ownership');
});
