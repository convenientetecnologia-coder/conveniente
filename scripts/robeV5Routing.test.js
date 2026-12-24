'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('fs'),path=require('path');
const v5=require('./robeV5'),source=fs.readFileSync(path.join(__dirname,'robe.js'),'utf8');
const begin=source.indexOf('async function pickPostingSlotForRunV2('),end=source.indexOf('async function pickPostingCityForRunV2(',begin);
function fixture(mode='v5_accounts',accounts=['x','y','z'],options={}){
 const cfg={robe:{workMode:mode,cidadesExtrasGlobais:['A','B','C'],v5CitiesPerAccount:2}},state={meta:{},lastBlock:{rows:[{city:'A',count:5},{city:'B',count:3},{city:'C',count:2}]},planValidUntil:Date.now()+60000,consumedTotal:0,queue:[{city:'A',size:'P'},{city:'B',size:'M'}]};
 if(options.grouped)Object.assign(cfg.robe,{v5AssignmentMode:'shared_groups',v5AccountsPerGroup:9,v5MaxCitiesPerGroup:3});
 if(options.weights)state.lastBlock.rows.forEach((r,i)=>{r.weight=options.weights[i];r.count=1;});
 state.meta.configSig=JSON.stringify({country:'br',workMode:mode,cooldownMinMinutes:0,cooldownMaxMinutes:0,v4NeighborhoodDirectedPercent:90,v4ExactNeighborhoodPercent:90,cities:['a','b','c'],v2Tuning:{}});
 const slots=['A','B','C'].flatMap(city=>['P','M','G'].map(size=>({city,size,scope:'directed',neighborhoodId:city+size})));
 if(mode==='v5_accounts')v5.installBlock(state,{queue:slots,planGeneratedAt:Date.now()});
 let tail=Promise.resolve(),regens=0;const audit=[];
 const pick=vm.runInNewContext(source.slice(begin,end)+'\npickPostingSlotForRunV2',{
  serverConfig:{readServerConfigEffective:()=>cfg},getRobeQueueCountryId:()=> 'br',normalizeCityList:x=>x,cityNormKey:x=>x.toLowerCase(),
  require:name=>{assert.equal(name,'./robeV5');return {...v5,roster:async options=>{assert.equal(options.fresh,true);return accounts}}},
  withRobeV2QueueLock:fn=>{const next=tail.then(()=>fn(state));tail=next.catch(()=>{});return next},
  scheduleRobeV2Regeneration:async()=>{regens++},robeQueueItemToSlot:x=>x,clearRobeV2LastBlockState:()=>{},Date,
  provisionAudit:{append:event=>audit.push(event)},
 });
 return {cfg,state,pick,audit,regens:()=>regens};
}
test('actual V5 picker serializes concurrent workers and only takes assigned V4 payloads',async()=>{
 const {state,pick,audit,regens}=fixture();
 const result=await Promise.all(Array.from({length:60},(_,i)=>pick(['x','y','z'][i%3])));
 result.forEach((slot,i)=>{assert(state.v5.plan.assignments[['x','y','z'][i%3]].includes(slot.city.toLowerCase()));assert(['P','M','G'].includes(slot.size));assert(slot.neighborhoodId)});
 assert.equal(state.consumedTotal,60);assert(regens()>0);
 assert.equal(audit.length,60);audit.forEach((event,i)=>{assert.equal(event.event,'robe_v5_slot_selected');assert.equal(event.city,result[i].city);assert.equal(event.assignmentRevision,state.v5.plan.revision);});
});
test('actual production picker serializes shared 60/25/15 credits across eight accounts and unequal batches',async()=>{
 const ids=Array.from({length:8},(_,i)=>'account-'+i),{state,pick,audit}=fixture('v5_accounts',ids,{grouped:true,weights:[0.60,0.25,0.15]}),contexts=ids.map(()=>({cities:['A','B','C','A']}));
 const rows=await Promise.all(Array.from({length:200},(_,i)=>pick(ids[i%8],{batch:contexts[i%8]})));
 const counts=Object.fromEntries(['A','B','C'].map(city=>[city,rows.filter(r=>r.city===city).length]));
 assert.deepEqual(counts,{A:120,B:50,C:30});assert.equal(state.consumedTotal,200);assert.equal(audit.length,200);
 assert.equal(state.v5.plan.groups.length,1);assert.equal(Object.keys(state.v5.groupMeters).length,1);
});
test('actual V4 picker keeps its global FIFO unchanged',async()=>{
 const {state,pick}=fixture('v4_bairros');
 assert.equal((await pick('x')).city,'A');assert.equal((await pick('y')).city,'B');assert.equal(state.consumedTotal,2);assert.equal(state.v5,undefined);
});
test('actual V5 picker refills only the assigned city while other city queues remain unused',async()=>{
 const {state,pick,regens}=fixture('v5_accounts',['x','y','z','a','b','c','d','e','f']);
 state.lastBlock.rows.forEach(row=>row.count=1);
 const first=await pick('x'),city=first.city;
 state.queue=[{city:city==='A'?'B':'A',size:'G'}];
 for(let n=0;n<75;n++)assert.equal((await pick('x')).city,city);
 assert.equal(state.v5.plan.assignments.x.length,1);assert(regens()>0);
 for(const [id,pool]of Object.entries(state.v5.pools))if(id!==city.toLowerCase())assert.equal(pool.pending.length,pool.template.length);
});
test('exhausting one city requests a new block immediately without waiting for other cities',async()=>{
 const {state,pick,regens}=fixture('v5_accounts',['x','y','z','a','b','c','d','e','f']);state.lastBlock.rows.forEach(row=>row.count=1);
 const first=await pick('x');assert.equal(first.v5CityCycleExhausted,false);assert.equal(regens(),0);
 await pick('x');const last=await pick('x');assert.equal(last.v5CityCycleExhausted,true);assert.equal(regens(),1);
 const next=await pick('x');assert.equal(next.city,first.city);assert.equal(next.v5CityCycleExhausted,false);assert.equal(regens(),1);
 for(const [id,pool]of Object.entries(state.v5.pools))if(id!==first.city.toLowerCase())assert.equal(pool.pending.length,pool.template.length);
});
test('V5 settings have no city limit; legacy values are ignored without altering the default mode',()=>{
 const config=require('./serverConfig');
 for(const legacy of [1,3,'all',0,'obsolete']){const r=config.validateServerConfigPayload({robe:{workMode:'v5_accounts',v5CitiesPerAccount:legacy}});assert.equal(r.ok,true);assert.equal(r.normalized.robe.workMode,'v5_accounts');assert(!Object.hasOwn(r.normalized.robe,'v5CitiesPerAccount'));}
 assert.equal(config.buildNormalizedConfig({robe:{workMode:'v4_bairros'}}).robe.workMode,'v4_bairros');
 assert.equal(config.buildNormalizedConfig({}).robe.workMode,'v3_pmg');
});
