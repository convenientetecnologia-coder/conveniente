'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(require.resolve('./worker'),'utf8');
const start=source.indexOf('        if(want.active===true&&!ctrl.virtus&&!ctrl._virtusStarting');
const end=source.indexOf('        // Proxy account health belongs',start);
function tick({busy=true,runtime=null,human=false}={}){
 const events=[],ctrl={browser:{},virtus:runtime,humanControl:human};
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
