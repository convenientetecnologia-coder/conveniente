'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),vm=require('vm'),path=require('path');
const v5=require('./robeV5');
function fixture(){const cfg={robe:{cidadesExtrasGlobais:['A','B','C'],v5CitiesPerAccount:2}},state={lastBlock:{rows:[{city:'A',count:5},{city:'B',count:3},{city:'C',count:2}]}};
 const queue=['A','B','C'].flatMap(city=>['P','M','G'].map(size=>({city,size,scope:'directed',neighborhoodId:city+'-'+size,locationPool:[city+' bairro '+size]})));
 v5.installBlock(state,{queue,planGeneratedAt:1});return{cfg,state,queue,accounts:['x','y','z']};}
test('selected slots stay inside assigned cities and preserve complete V4 neighborhood/PMG payloads',()=>{
 const {cfg,state,queue,accounts}=fixture();
 for(let n=0;n<450;n++){const account=accounts[n%3],slot=v5.take(state,cfg,accounts,account);assert(state.v5.plan.assignments[account].includes(slot.city.toLowerCase()));const {v5AssignmentRevision,v5CityCycleExhausted,v5IdentityRecovery,...payload}=slot;assert.deepEqual(payload,queue.find(s=>s.city===slot.city&&s.size===slot.size));}
 for(const pool of Object.values(state.v5.pools)){assert(pool.pending.length<=pool.template.length);assert(pool.cycles>0);}
});
test('serialization/restart and pool refill never reassign cities or grow queues without bound',()=>{
 const {cfg,state,queue,accounts}=fixture();v5.take(state,cfg,accounts,'x');const plan=JSON.stringify(state.v5.plan.assignments);
 const restart=JSON.parse(JSON.stringify(state));for(let n=0;n<1000;n++)v5.take(restart,cfg,accounts,'x');
 assert.equal(JSON.stringify(restart.v5.plan.assignments),plan);
 assert(Object.values(restart.v5.pools).reduce((n,p)=>n+p.pending.length,0)<=queue.length);
 v5.installBlock(restart,{queue,planGeneratedAt:2});assert.equal(JSON.stringify(restart.v5.plan.assignments),plan);
 assert.throws(()=>v5.take(restart,cfg,accounts,'not-eligible'),/account_not_eligible/);
});
test('independent city cycle cannot strand an account when other cities still have unused slots',()=>{
 const {cfg,state}=fixture(),accounts=['x','y','z','a','b','c','d','e','f'];cfg.robe.v5CitiesPerAccount=1;
 state.lastBlock.rows.forEach(row=>row.count=1);
 for(let n=0;n<100;n++)assert(v5.take(state,cfg,accounts,'x'));
 assert.equal(state.v5.plan.assignments.x.length,1);
 const assigned=state.v5.plan.assignments.x[0];
 for(const [id,pool]of Object.entries(state.v5.pools))if(id!==assigned)assert.equal(pool.pending.length,pool.template.length);
 assert(state.v5.pools[assigned].cycles>0);
});
test('multiple assigned cities use weighted rotation, independent of account cooldown or the global FIFO',()=>{
 const {cfg,state,accounts}=fixture(),counts={A:0,B:0,C:0};
 // The account can return after any cooldown; neither time nor another city's
 // position in the compatibility FIFO gates its independent pools.
 state.queue=[{city:'not-assigned',size:'G'}];
 for(let i=0;i<1000;i++){const slot=v5.take(state,cfg,accounts,'x');counts[slot.city]++;}
 assert.deepEqual(counts,{A:500,B:300,C:200});
 assert.deepEqual(state.queue,[{city:'not-assigned',size:'G'}]);
 for(const id of ['y','z'])assert(!state.v5.meters[id]);
});
test('identity recovery can post a probe without being counted as coverage, including zero healthy accounts',()=>{
 const {cfg,state}=fixture();
 const slot=v5.take(state,cfg,[],'pending',{recoveryCity:'a'});assert.equal(slot.city,'A');assert.equal(slot.v5IdentityRecovery,true);assert.equal(state.v5.plan.eligibleCount,0);assert.equal(state.v5.plan.assignments.pending,undefined);assert(state.v5.plan.cities.every(c=>c.accounts===0));
 assert.throws(()=>v5.take(state,cfg,[],'pending'),/not_eligible/);assert.throws(()=>v5.take(state,cfg,[],'pending',{recoveryCity:'outside'}),/not_eligible/);
});
test('V5 rounding keeps a slot in every configured city, even with zero healthy accounts',()=>{
 for(const counts of [[18,0,0],[1,0,0],[1,1,1],[100,2,0,0]]){
  const calc={ok:true,rows:counts.map((count,i)=>({city:'C'+i,count,weight:100-i})),countsByCity:{}},result=v5.ensureCitySlots(calc);
  assert(result.rows.every(r=>r.count>=1));assert.equal(result.rows.reduce((s,r)=>s+r.count,0),Math.max(counts.length,counts.reduce((a,b)=>a+b,0)));assert.deepEqual(calc.rows.map(r=>r.count),counts);
 }
});
test('pending identity is excluded before midnight, after midnight and past 24h until a proved release',async()=>{
 const {state:identity}=require('./marketplaceIdentityState'),module={exports:{}},manifests={pending:{accountFlags:{robeIdDocDoneAt:Date.now()-48*3600000}},clear:{accountFlags:{robeIdDocDoneAt:Date.now()-48*3600000},marketplaceIdentity:{state:'clear',clearedAt:Date.now()}},fresh:{accountFlags:{}}};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'robeV5.js'),'utf8'),{__dirname,module,exports:module.exports,require:name=>{
  if(name==='./fileStore')return {desiredPath:'fixture',readJsonSafe:()=>({perfis:{}}),loadPerfisJson:()=>Object.keys(manifests).map(nome=>({nome}))};
  if(name==='./manifestStore')return {read:async name=>manifests[name]};
  return require(name);
 },Date});
 assert(identity(manifests.pending).pending);assert.deepEqual(Array.from(await module.exports.roster({fresh:true})),['clear','fresh']);
 manifests.pending.marketplaceIdentity={state:'clear',clearedAt:Date.now()};assert.deepEqual(Array.from(await module.exports.roster({fresh:true})),['pending','clear','fresh']);
});
test('roster ignores proxy/offline/working state; excludes terminal, login and pending registration',async()=>{
 const profiles=['healthy-offline','healthy-working','ban','pending','login','missing'].map(nome=>({nome}));
 const module={exports:{}};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'robeV5.js'),'utf8'),{__dirname,module,exports:module.exports,require:name=>{
  if(name==='./fileStore')return {desiredPath:'fixture',readJsonSafe:()=>({perfis:{pending:{provisioningPending:true}}}),loadPerfisJson:()=>profiles};
  if(name==='./manifestStore')return {read:async name=>name==='missing'?null:{accountFlags:name==='ban'?{banned:true}:name==='login'?{loginRequired:true}:{}}};
  if(name==='./terminalAccountPolicy')return {reason:f=>f.banned?'ban':null};
  return require(name);
 },Date});
 assert.deepEqual(Array.from(await module.exports.roster()),['healthy-offline','healthy-working']);
});
test('eligibility changes, terminal flags, new accounts and refreshed V4 weights rebalance automatically',async()=>{
 const profileIds=Array.from({length:18},(_,i)=>'account-'+i),profiles=profileIds.map(nome=>({nome})),manifests=Object.fromEntries(profileIds.map(id=>[id,{accountFlags:{}}]));
 const module={exports:{}};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'robeV5.js'),'utf8'),{__dirname,module,exports:module.exports,require:name=>{
  if(name==='./fileStore')return {desiredPath:'fixture',readJsonSafe:()=>({perfis:{}}),loadPerfisJson:()=>profiles};
  if(name==='./manifestStore')return {read:async name=>manifests[name]};
  if(name==='node:fs')return {readFileSync:()=>'{"v5":{}}'};
  return require(name);
 },Date});
 const service=module.exports,cfg={robe:{cidadesExtrasGlobais:profileIds.map((_,i)=>'City '+i)}};
 const state={lastBlock:{rows:cfg.robe.cidadesExtrasGlobais.map((city,i)=>({city,count:i+1}))}};
 const first=service.reconcile(state,cfg,await service.roster({fresh:true}));assert.equal(first.totalLinks,54);
 for(const flag of ['banned','captchaCheckpoint','marketplaceDisabled','idVirtus','identityRequired','identitySubmitted','whatsappConfirm','accountCodePhone','accountCodeWhatsapp','accountCodeEmail']){
  manifests[profileIds[17]].accountFlags={[flag]:true};
  const live=await service.roster({fresh:true});assert.equal(live.length,17);assert(!live.includes(profileIds[17]));
  const changed=service.reconcile(state,cfg,live);assert.equal(changed.effectiveLimit,4);assert(changed.cities.every(c=>c.accounts===3));
  manifests[profileIds[17]].accountFlags={};const restored=service.reconcile(state,cfg,await service.roster({fresh:true}));assert.equal(restored.effectiveLimit,3);
 }
 // An authenticator step is handled by login and is no longer a terminal deletion.
 manifests[profileIds[17]].accountFlags={twoFactor:true};
 assert.equal((await service.roster({fresh:true})).length,18);
 manifests[profileIds[17]].accountFlags={};
 profiles.push({nome:'new-account'});manifests['new-account']={accountFlags:{}};
 const entered=service.reconcile(state,cfg,await service.roster({fresh:true}));assert.equal(entered.eligibleCount,19);assert.equal(entered.totalLinks,54);assert(entered.assignments['new-account'].length>=2);
 state.lastBlock.rows[0].count=1000;const weighted=service.reconcile(state,cfg,await service.roster({fresh:true}));assert.notEqual(weighted.signature,entered.signature);assert(weighted.cities.every(c=>c.accounts===3));
});
test('background rebalance runs fresh without the dashboard, gates V4, and does not duplicate timers',async()=>{
 const module={exports:{}},cfg={robe:{workMode:'v4_bairros'}};let calls=0,tick,timers=0;
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'robeV5.js'),'utf8'),{__dirname,module,exports:module.exports,require:name=>{
  if(name==='./serverConfig')return {readServerConfigEffective:()=>cfg};
  if(name==='./robe')return {syncRobeV5Assignments:async options=>{assert.equal(options.force,true);calls++}};
  return require(name);
 },Date});
 const setTimer=fn=>{timers++;tick=fn;return {unref(){}}};
 module.exports.startRebalancer({setTimer});module.exports.startRebalancer({setTimer});assert.equal(timers,1);
 await tick();assert.equal(calls,0);cfg.robe.workMode='v5_accounts';await tick();assert.equal(calls,1);
});
