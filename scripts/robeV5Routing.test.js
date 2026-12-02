'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('fs'),path=require('path');
const v5=require('./robeV5'),source=fs.readFileSync(path.join(__dirname,'robe.js'),'utf8');
const begin=source.indexOf('async function pickPostingSlotForRunV2('),end=source.indexOf('async function pickPostingCityForRunV2(',begin);
function fixture(mode='v5_accounts'){
 const cfg={robe:{workMode:mode,cidadesExtrasGlobais:['A','B','C'],v5CitiesPerAccount:2}},state={meta:{},lastBlock:{rows:[{city:'A',count:5},{city:'B',count:3},{city:'C',count:2}]},planValidUntil:Date.now()+60000,consumedTotal:0,queue:[{city:'A',size:'P'},{city:'B',size:'M'}]};
 state.meta.configSig=JSON.stringify({country:'br',workMode:mode,cooldownMinMinutes:0,cooldownMaxMinutes:0,v4NeighborhoodDirectedPercent:90,v4ExactNeighborhoodPercent:90,cities:['a','b','c'],v2Tuning:{}});
 const slots=['A','B','C'].flatMap(city=>['P','M','G'].map(size=>({city,size,scope:'directed',neighborhoodId:city+size})));
 if(mode==='v5_accounts')v5.installBlock(state,{queue:slots,planGeneratedAt:Date.now()});
 let tail=Promise.resolve(),regens=0;
 const pick=vm.runInNewContext(source.slice(begin,end)+'\npickPostingSlotForRunV2',{
  serverConfig:{readServerConfigEffective:()=>cfg},getRobeQueueCountryId:()=> 'br',normalizeCityList:x=>x,cityNormKey:x=>x.toLowerCase(),
  require:name=>{assert.equal(name,'./robeV5');return {...v5,roster:async()=>['x','y','z']}},
  withRobeV2QueueLock:fn=>{const next=tail.then(()=>fn(state));tail=next.catch(()=>{});return next},
  scheduleRobeV2Regeneration:async()=>{regens++},robeQueueItemToSlot:x=>x,clearRobeV2LastBlockState:()=>{},Date,
 });
 return {cfg,state,pick,regens:()=>regens};
}
test('actual V5 picker serializes concurrent workers and only takes assigned V4 payloads',async()=>{
 const {state,pick,regens}=fixture();
 const result=await Promise.all(Array.from({length:60},(_,i)=>pick(['x','y','z'][i%3])));
 result.forEach((slot,i)=>{assert(state.v5.plan.assignments[['x','y','z'][i%3]].includes(slot.city.toLowerCase()));assert(['P','M','G'].includes(slot.size));assert(slot.neighborhoodId)});
 assert.equal(state.consumedTotal,60);assert.equal(regens(),0);
});
test('actual V4 picker keeps its global FIFO unchanged',async()=>{
 const {state,pick}=fixture('v4_bairros');
 assert.equal((await pick('x')).city,'A');assert.equal((await pick('y')).city,'B');assert.equal(state.consumedTotal,2);assert.equal(state.v5,undefined);
});
test('settings normalize and validate V5, all, invalid values, without altering the default mode',()=>{
 const config=require('./serverConfig');
 for(const limit of [1,2,3,4,5,'all']){const r=config.validateServerConfigPayload({robe:{workMode:'v5_accounts',v5CitiesPerAccount:limit}});assert.equal(r.ok,true);assert.equal(r.normalized.robe.workMode,'v5_accounts');assert.equal(r.normalized.robe.v5CitiesPerAccount,limit);}
 for(const bad of [0,-1,1.5,'oops',Infinity])assert.equal(config.validateServerConfigPayload({robe:{v5CitiesPerAccount:bad}}).ok,false);
 assert.equal(config.buildNormalizedConfig({robe:{workMode:'v4_bairros'}}).robe.workMode,'v4_bairros');
 assert.equal(config.buildNormalizedConfig({}).robe.workMode,'v3_pmg');
});
