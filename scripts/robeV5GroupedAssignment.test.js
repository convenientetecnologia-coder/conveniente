'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),grouped=require('./robeV5GroupedAssignment'),v5=require('./robeV5');
const accounts=n=>Array.from({length:n},(_,i)=>'account-'+String(i).padStart(3,'0'));
const cities=n=>Array.from({length:n},(_,i)=>({id:'city-'+i,label:'City '+i,weight:(i+1)*3}));
const run=(n,m,previous,options={})=>grouped.reconcile({accounts:accounts(n),cities:cities(m),previous,accountsPerGroup:6,maxCitiesPerGroup:2,...options});
function invariant(p){
 assert.equal(p.mode,'shared_groups');assert.equal(Object.keys(p.assignments).length,p.eligibleCount);
 const all=p.groups.flatMap(g=>g.accounts);assert.equal(all.length,p.eligibleCount);assert.equal(new Set(all).size,all.length);
 assert.equal(p.groups.flatMap(g=>g.cities).length,p.cityCount);assert.equal(new Set(p.groups.flatMap(g=>g.cities)).size,p.cityCount);
 for(const g of p.groups){assert(g.cities.length>=1&&g.cities.length<=p.maxCitiesPerGroup);assert(g.accounts.length>=3);for(const id of g.accounts)assert.deepEqual(p.assignments[id],g.cities);}
 const sizes=p.groups.map(g=>g.cities.length);assert(Math.max(...sizes)-Math.min(...sizes)<=1);
 if(p.accountsPerGroup>=6&&p.eligibleCount>=6*Math.ceil(p.cityCount/p.maxCitiesPerGroup))assert(p.groups.every(g=>g.accounts.length>=6));
 for(const c of p.cities){const matched=Object.values(p.assignments).filter(row=>row.includes(c.id)).length;assert.equal(c.accounts,matched);assert(matched>=3);}
}
test('12 accounts / 4 cities forms exactly two exclusive six-account groups sharing two cities',()=>{
 const p=run(12,4);invariant(p);assert.equal(p.groups.length,2);assert(p.groups.every(g=>g.accounts.length===6&&g.cities.length===2));assert(p.cities.every(c=>c.accounts===6));
});
test('18 accounts / 4 cities becomes three six-account groups: two single cities and one pair',()=>{
 const p=run(18,4,run(12,4));invariant(p);assert.equal(p.groups.length,3);assert(p.groups.every(g=>g.accounts.length===6));assert.deepEqual(p.groups.map(g=>g.cities.length).sort(),[1,1,2]);
});
test('current fleet uses every eligible account and all 24 cities without duplicate group membership',()=>{
 for(const [n,m]of [[10,4],[16,5],[15,5],[11,4],[8,3],[8,3]]){const p=run(n,m);invariant(p);const total=p.groups.reduce((s,g)=>s+g.accounts.length,0);assert.equal(total,n);}
});
test('9x2 and 9x3 are configurable; surplus accounts remain useful after cities reach one per group',()=>{
 const a=run(18,4,null,{accountsPerGroup:9});invariant(a);assert(a.groups.every(g=>g.accounts.length===9&&g.cities.length===2));
 const b=run(9,3,null,{accountsPerGroup:9,maxCitiesPerGroup:3});invariant(b);assert.equal(b.groups.length,1);assert.equal(b.groups[0].accounts.length,9);assert.equal(b.groups[0].cities.length,3);
 const c=run(30,4);invariant(c);assert.equal(c.groups.length,4);assert(c.groups.every(g=>g.cities.length===1));
});
test('9x3 keeps eight accounts together in all three cities',()=>{
 const p=run(8,3,null,{accountsPerGroup:9,maxCitiesPerGroup:3});invariant(p);assert.equal(p.groups.length,1);assert.equal(p.groups[0].accounts.length,8);assert.equal(p.groups[0].cities.length,3);
});
test('ten or eleven accounts are not split below six per city when all three cities fit one group',()=>{
 for(const n of [10,11]){const p=run(n,3,null,{accountsPerGroup:9,maxCitiesPerGroup:3});invariant(p);assert.equal(p.groups.length,1);assert(p.cities.every(c=>c.accounts===n));}
});
test('18 accounts / five cities shares eleven accounts across three cities and seven across two',()=>{
 const p=run(18,5,null,{accountsPerGroup:9,maxCitiesPerGroup:3});invariant(p);
 assert.deepEqual(p.groups.map(g=>[g.cities.length,g.accounts.length]).sort((a,b)=>a[0]-b[0]),[[2,7],[3,11]]);
});
test('city groups stay balanced and account shares follow city counts while preferring at least six per city',()=>{
 for(const [n,m,expected]of [[12,4,[[2,6],[2,6]]],[16,5,[[2,6],[3,10]]],[15,5,[[2,6],[3,9]]],[11,4,[[2,5],[2,6]]],[20,7,[[2,6],[2,6],[3,8]]]]){
  const p=run(n,m,null,{accountsPerGroup:9,maxCitiesPerGroup:3});invariant(p);assert.deepEqual(p.groups.map(g=>[g.cities.length,g.accounts.length]).sort((a,b)=>a[0]-b[0]),expected);
 }
});
test('migration from equal six-by-two groups uses all eight accounts across three cities and remains stable',()=>{
 const before=run(8,3),next=run(8,3,before,{accountsPerGroup:9,maxCitiesPerGroup:3});invariant(next);
 assert.equal(next.groups.length,1);assert.equal(next.groups[0].accounts.length,8);assert.equal(next.groups[0].cities.length,3);
 assert.equal(run(8,3,next,{accountsPerGroup:9,maxCitiesPerGroup:3}),next);
 const old=run(16,5),after=run(16,5,old,{accountsPerGroup:9,maxCitiesPerGroup:3});invariant(after);
 assert.deepEqual(after.groups.map(g=>[g.cities.length,g.accounts.length]).sort((a,b)=>a[0]-b[0]),[[2,6],[3,10]]);
 const weighted=grouped.reconcile({accounts:accounts(16),cities:cities(5).map(c=>({...c,weight:1000-c.weight})),previous:after,accountsPerGroup:9,maxCitiesPerGroup:3});
 assert.deepEqual(weighted.assignments,after.assignments);assert.deepEqual(weighted.groups,after.groups);
});
test('restart, input ordering and changing city weights do not reshuffle existing groups',()=>{
 const p=run(12,4);assert.equal(run(12,4,p),p);
 const next=grouped.reconcile({accounts:accounts(12).reverse(),cities:cities(4).reverse().map(c=>({...c,weight:999-c.weight})),previous:p,accountsPerGroup:6,maxCitiesPerGroup:2});
 invariant(next);assert.deepEqual(next.assignments,p.assignments);assert.deepEqual(next.groups,p.groups);
});
test('an addition within the same group count changes only the new account; removal never retains the missing account',()=>{
 const p=run(10,4),next=run(11,4,p);invariant(next);for(const id of accounts(10))assert.deepEqual(next.assignments[id],p.assignments[id]);
 const removed=run(10,4,next);invariant(removed);assert(!Object.hasOwn(removed.assignments,'account-010'));for(const id of accounts(10))assert.deepEqual(removed.assignments[id],p.assignments[id]);
});
test('city removal, addition and group count changes keep coverage and preserve surviving complete groups where feasible',()=>{
 let p=run(18,5);const same=p.groups.find(g=>g.cities.length===1&&g.cities[0]!=='city-4');
 p=run(18,4,p);invariant(p);if(same)assert(p.groups.some(g=>JSON.stringify(g.cities)===JSON.stringify(same.cities)));
 p=run(12,6,p,{maxCitiesPerGroup:3});invariant(p);
 p=run(18,7,p,{maxCitiesPerGroup:3});invariant(p);assert.equal(p.cityCount,7);
});
test('infeasible small populations explicitly retain automatic coverage instead of losing cities or accounts',()=>{
 for(const [n,m]of [[0,3],[2,3],[5,4],[3,0],[3,9]]){const p=run(n,m);assert.equal(p.mode,'automatic');assert.equal(p.groupFallbackReason,'insufficient_accounts_for_shared_groups');assert.equal(Object.keys(p.assignments).length,n);}
});
test('actual V5 selector consumes both cities and their existing PMG payloads without adding any publication',()=>{
 const ids=accounts(12),cs=cities(4),cfg={robe:{v5AssignmentMode:'shared_groups',v5AccountsPerGroup:6,v5MaxCitiesPerGroup:2,cidadesExtrasGlobais:cs.map(c=>c.label)}},state={lastBlock:{rows:cs.map(c=>({city:c.label,count:c.weight}))}};
 v5.installBlock(state,{planGeneratedAt:1,queue:cs.flatMap(c=>['P','M','G'].map(size=>({city:c.label,size,neighborhoodId:c.id+size})))});
 const selected={};
 for(const id of ids){const batch={cities:[]};for(let i=0;i<4;i++){const slot=v5.take(state,cfg,ids,id,{batch});assert(slot.neighborhoodId);assert(['P','M','G'].includes(slot.size));batch.cities.push(slot.city);selected[slot.city]=(selected[slot.city]||0)+1;}assert.equal(batch.cities.length,4);}
 invariant(state.v5.plan);assert.equal(state.consumedTotal,48);
 for(const group of state.v5.plan.groups){const rows=state.v5.plan.cities.filter(c=>group.cities.includes(c.id)),sum=rows.reduce((n,c)=>n+c.weight,0);for(const c of rows){assert(selected[c.label]>0);assert(Math.abs(selected[c.label]-24*c.weight/sum)<=1);}}
 const automatic=v5.reconcile(state,{robe:{...cfg.robe,v5AssignmentMode:'automatic'}},ids);assert.equal(automatic.mode,'automatic');assert(Object.values(automatic.assignments).every(row=>row.length===1));
});
test('actual V5 batch selector shares all three cities proportionally across eight accounts and preserves PMG payloads',()=>{
 const ids=accounts(8),cs=cities(3),cfg={robe:{v5AssignmentMode:'shared_groups',v5AccountsPerGroup:9,v5MaxCitiesPerGroup:3,cidadesExtrasGlobais:cs.map(c=>c.label)}},state={lastBlock:{rows:cs.map(c=>({city:c.label,count:c.weight}))}};
 v5.installBlock(state,{planGeneratedAt:1,queue:cs.flatMap(c=>['P','M','G'].map(size=>({city:c.label,size,neighborhoodId:c.id+size})))});
 const selected={};
 for(const id of ids){const batch={cities:[]};for(let i=0;i<6;i++){const slot=v5.take(state,cfg,ids,id,{batch});assert(slot.neighborhoodId);assert(['P','M','G'].includes(slot.size));batch.cities.push(slot.city);selected[slot.city]=(selected[slot.city]||0)+1;}assert.equal(batch.cities.length,6);}
 assert.deepEqual(selected,{'City 2':24,'City 1':16,'City 0':8});
 invariant(state.v5.plan);assert.equal(state.v5.plan.groups.length,1);assert.equal(state.consumedTotal,48);
});
test('deterministic account and city churn remains bounded and never loses eligible coverage',()=>{
 let seed=12,previous;const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed;};
 for(let i=0;i<80;i++){const m=1+random()%12,n=3*m+random()%30;previous=grouped.reconcile({accounts:accounts(n),cities:cities(m),previous,accountsPerGroup:[3,6,9][random()%3],maxCitiesPerGroup:1+random()%3});invariant(previous);}
});
