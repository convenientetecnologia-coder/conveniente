'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),v5=require('./robeV5');
function fixture(weights,{accountsCount=8,counts=weights}={}){
 const labels=weights.map((_,i)=>String.fromCharCode(65+i)),accounts=Array.from({length:accountsCount},(_,i)=>'account-'+i);
 const cfg={robe:{v5AssignmentMode:'shared_groups',v5AccountsPerGroup:9,v5MaxCitiesPerGroup:3,cidadesExtrasGlobais:labels}};
 const state={lastBlock:{rows:labels.map((city,i)=>({city,count:counts[i],weight:weights[i]}))}};
 const queue=labels.flatMap(city=>['P','M','G'].map(size=>({city,size,scope:'directed',neighborhoodId:city+size,locationPool:[city+' location '+size]})));
 v5.installBlock(state,{queue,planGeneratedAt:1});return{labels,accounts,cfg,state,queue};
}
function batch(f,account,count){const context={cities:[]};for(let i=0;i<count;i++){const slot=v5.take(f.state,f.cfg,f.accounts,account,{batch:context});context.cities.push(slot.city);assert(f.queue.some(s=>s.city===slot.city&&s.size===slot.size&&s.neighborhoodId===slot.neighborhoodId));}return context.cities;}
const counts=(rows,labels)=>Object.fromEntries(labels.map(city=>[city,rows.filter(c=>c===city).length]));
test('two-city 70/30 weights are honored inside batches instead of being forced to 50/50',()=>{
 const f=fixture([70,30],{accountsCount:6}),picked=[];
 for(let round=0;round<10;round++)picked.push(...batch(f,f.accounts[round%6],10));
 assert.deepEqual(counts(picked,f.labels),{A:70,B:30});assert(picked.some((city,i)=>city===picked[i+1]));
});
test('eight accounts share a single weighted balance across unequal 9/15/7/12/5-ad batches',()=>{
 const f=fixture([0.60,0.25,0.15],{counts:[1,1,1]}),picked=[];let round=0;
 while(picked.length<1000){const count=Math.min([9,15,7,12,5][round%5],1000-picked.length);picked.push(...batch(f,f.accounts[round%8],count));round++;}
 assert.deepEqual(counts(picked,f.labels),{A:600,B:250,C:150});assert.equal(Object.keys(f.state.v5.groupMeters).length,1);
 assert(Object.values(f.state.v5.meters).every(m=>Object.keys(m).length===0));
});
test('illustrative 45/33/22 weights produce 4/3/2 for nine ads then 7/5/3 for fifteen',()=>{
 const f=fixture([45,33,22]);assert.deepEqual(counts(batch(f,f.accounts[0],9),f.labels),{A:4,B:3,C:2});
 assert.deepEqual(counts(batch(f,f.accounts[1],15),f.labels),{A:7,B:5,C:3});
});
test('raw calculated weights take precedence over rounded location slot counts and keep fractional ratios',()=>{
 const f=fixture([0.60,0.25,0.15],{counts:[3,3,3]}),plan=v5.reconcile(f.state,f.cfg,f.accounts);
 const by=Object.fromEntries(plan.cities.map(c=>[c.label,c.weight])),sum=Object.values(by).reduce((a,b)=>a+b,0);
 for(const [i,label]of f.labels.entries())assert(Math.abs(by[label]/sum-[0.6,0.25,0.15][i])<1e-10);
});
test('new location blocks immediately rebalance future choices without moving accounts or erasing the balance',()=>{
 const f=fixture([60,25,15]);batch(f,f.accounts[0],20);const assignments=JSON.stringify(f.state.v5.plan.assignments),before=JSON.stringify(f.state.v5.groupMeters);
 f.state.lastBlock.rows.forEach((r,i)=>{r.weight=[15,25,60][i];r.count=1;});
 v5.installBlock(f.state,{queue:f.queue,planGeneratedAt:2});assert.equal(JSON.stringify(f.state.v5.groupMeters),before);
 const picked=[];for(let i=0;i<10;i++)picked.push(...batch(f,f.accounts[i%8],10));
 assert.deepEqual(counts(picked,f.labels),{A:15,B:25,C:60});assert.equal(JSON.stringify(f.state.v5.plan.assignments),assignments);
});
test('JSON restart preserves the exact next sequence and small positive cities keep participating',()=>{
 const f=fixture([98,1,1]);batch(f,f.accounts[0],13);const restored={...f,state:JSON.parse(JSON.stringify(f.state))};
 assert.deepEqual(batch(restored,f.accounts[1],1000),batch(f,f.accounts[1],1000));
 const fresh=fixture([98,1,1]);assert.deepEqual(counts(batch(fresh,fresh.accounts[0],1000),fresh.labels),{A:980,B:10,C:10});
});
test('city-group balances remain isolated and stale group balances are pruned on membership changes',()=>{
 const f=fixture([60,25,10,5],{accountsCount:12}),plan=v5.reconcile(f.state,f.cfg,f.accounts),[a,b]=plan.groups;
 batch(f,a.accounts[0],17);const first=JSON.stringify(f.state.v5.groupMeters[a.id]);batch(f,b.accounts[0],11);
 assert.equal(JSON.stringify(f.state.v5.groupMeters[a.id]),first);assert.equal(Object.keys(f.state.v5.groupMeters).length,2);
 f.cfg.robe.cidadesExtrasGlobais=['A','B','C'];f.state.lastBlock.rows.pop();batch(f,f.accounts[0],1);
 assert(Object.keys(f.state.v5.groupMeters).every(id=>f.state.v5.plan.groups.some(g=>g.id===id)));
});
test('older blocks without raw weights retain their count fallback and nonfinite weights stay safe',()=>{
 const f=fixture([NaN,Infinity,0],{counts:[6,3,1]});const picked=[];
 for(let i=0;i<10;i++)picked.push(...batch(f,f.accounts[i%8],10));
 assert.deepEqual(counts(picked,f.labels),{A:60,B:30,C:10});
});
