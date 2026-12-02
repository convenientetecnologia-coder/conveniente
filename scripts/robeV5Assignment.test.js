'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{reconcile,limits}=require('./robeV5Assignment');
const accounts=n=>Array.from({length:n},(_,i)=>'account-'+String(i).padStart(3,'0'));
const cities=weights=>weights.map((weight,i)=>({id:'city-'+i,label:'City '+i,weight}));
function invariant(p){
 assert.equal(Object.keys(p.assignments).length,p.eligibleCount);
 const counts=Object.fromEntries(p.cities.map(c=>[c.id,0]));
 for(const row of Object.values(p.assignments)){assert(row.length<=p.effectiveLimit);assert(row.length>=p.baseCitiesPerAccount);assert.equal(new Set(row).size,row.length);for(const id of row){assert(id in counts);counts[id]++;}}
 for(const c of p.cities){assert.equal(counts[c.id],c.accounts);assert.equal(c.accounts,c.target);assert(c.accounts>=c.lower&&c.accounts<=c.upper);assert(c.accounts>=p.minimumAccountsPerCity&&c.accounts<=p.eligibleCount);}
 for(const a of p.cities)for(const b of p.cities)if(a.weight>b.weight)assert(a.accounts>=b.accounts,'higher weight cannot get fewer accounts');
 assert.equal(Object.values(counts).reduce((a,b)=>a+b,0),p.totalLinks);
}
test('three-account redundancy has priority over desired three cities/account, and returns to normal',()=>{
 let previous;
 for(const [n,k]of [[18,3],[9,6],[6,9],[4,14],[3,18],[2,18],[1,18],[2,18],[3,18],[4,14],[6,9],[9,6],[18,3]]){
  const p=reconcile({accounts:accounts(n),cities:cities(Array(18).fill(1)),limit:3,previous});invariant(p);assert.equal(p.effectiveLimit,k);assert.equal(p.requestedLimit,3);previous=p;
 }
});
test('zero accounts is explicitly infeasible; all means all distinct cities',()=>{
 assert.equal(reconcile({cities:cities([1,2])}).feasible,false);
 const p=reconcile({accounts:accounts(4),cities:cities([50,30,10,5,5]),limit:'all'});invariant(p);assert.equal(p.effectiveLimit,5);
 assert.deepEqual(limits(17,18,1).validLimits,Array.from({length:15},(_,i)=>i+4));
});
test('Mãe 2: respects desired 3, suggests 4 for weighted redundancy without automatic dilution',()=>{
 const weights=[23,23,22,18,17,15,13,11,10,6,6,6,5,5,5,4,4,3];
 const p=reconcile({accounts:accounts(18),cities:cities(weights),limit:3});invariant(p);
 assert.equal(p.effectiveLimit,3);assert.equal(p.requestedLimit,3);assert.equal(p.recommendedLimit,4);assert(p.cities.every(c=>c.accounts===3));
 const weighted=reconcile({accounts:accounts(18),cities:cities(weights),limit:4,previous:p});invariant(weighted);assert(weighted.cities[0].accounts>3);assert(weighted.changes.length>=18);
 const same=reconcile({accounts:[...accounts(18)].reverse(),cities:[...cities(weights)].reverse(),limit:3,previous:p});assert.equal(same,p);
});
test('small weight variation within the same rounding bounds preserves every link',()=>{
 const p=reconcile({accounts:accounts(9),cities:cities([10,20,30,40]),limit:2});
 const next=reconcile({accounts:accounts(9),cities:cities([10.001,19.999,30,40]),limit:2,previous:p});invariant(next);assert.deepEqual(next.assignments,p.assignments);assert.equal(next.changes.length,0);
});
test('addition and removal preserve unaffected city order and removed-account history',()=>{
 const base=reconcile({accounts:accounts(18),cities:cities([50,30,10,5,5]),limit:3});
 const next=reconcile({accounts:accounts(16),cities:cities([40,20,10,15,15]),limit:3,previous:base});invariant(next);
 for(const id of accounts(16)){const kept=base.assignments[id].filter(c=>next.assignments[id].includes(c));assert.deepEqual(next.assignments[id].slice(0,kept.length),kept);}
 assert.deepEqual(next.remembered['account-017'],base.assignments['account-017']);
 const returned=reconcile({accounts:accounts(18),cities:cities([40,20,10,15,15]),limit:3,previous:next});invariant(returned);
});
test('18→17→18: only three extra receivers, lowest available load, then lowest-weight handoff',()=>{
 const cs=cities(Array.from({length:18},(_,i)=>i+1)),base=reconcile({accounts:accounts(18),cities:cs,limit:3});
 const next=reconcile({accounts:accounts(17),cities:cs,limit:3,previous:base});invariant(next);
 assert.equal(next.totalLinks,54);assert.equal(next.effectiveLimit,4);assert.equal(next.changes.length,3);
 assert.equal(Object.values(next.assignments).filter(row=>row.length===4).length,3);
 assert.equal(Object.values(next.assignments).filter(row=>row.length===3).length,14);
 const weights=Object.fromEntries(cs.map(c=>[c.id,c.weight])),lost=base.assignments['account-017'];
 const load=id=>base.assignments[id].reduce((sum,c)=>sum+weights[c],0);
 const survivors=accounts(17),candidates=lost.map(city=>survivors.filter(id=>!base.assignments[id].includes(city)));
 let minimumLoad=Infinity;
 for(const a of candidates[0])for(const b of candidates[1])for(const c of candidates[2])if(new Set([a,b,c]).size===3)minimumLoad=Math.min(minimumLoad,load(a)+load(b)+load(c));
 const donors=survivors.filter(id=>next.assignments[id].length===4);
 assert.equal(donors.reduce((sum,id)=>sum+load(id),0),minimumLoad);
 const returned=reconcile({accounts:accounts(18),cities:cs,limit:3,previous:next});invariant(returned);
 for(const id of survivors)assert(returned.assignments[id].every(city=>next.assignments[id].includes(city)));
 let minimumRemovedWeight=Infinity;
 for(const a of next.assignments[donors[0]])for(const b of next.assignments[donors[1]])for(const c of next.assignments[donors[2]])if(new Set([a,b,c]).size===3)minimumRemovedWeight=Math.min(minimumRemovedWeight,weights[a]+weights[b]+weights[c]);
 const removedWeight=donors.reduce((sum,id)=>sum+next.assignments[id].filter(c=>!returned.assignments[id].includes(c)).reduce((n,c)=>n+weights[c],0),0);
 assert.equal(removedWeight,minimumRemovedWeight);
});
function combinations(a,k){if(!k)return [[]];return a.flatMap((x,i)=>combinations(a.slice(i+1),k-1).map(rest=>[x,...rest]));}
test('brute-force oracle: globally minimal changes for the stable weighted integer quotas',()=>{
 const ids=accounts(5),cs=cities([3,5,7,11]),rows=combinations(cs.map(c=>c.id),3);
 for(let seed=0;seed<35;seed++){
  const old={assignments:Object.fromEntries(ids.map((id,i)=>[id,rows[(seed*(i+1)+i)%rows.length]]))};
  const p=reconcile({accounts:ids,cities:cs,limit:3,previous:old});invariant(p);let best=Infinity;
  for(const a of rows)for(const b of rows)for(const c of rows)for(const d of rows)for(const e of rows){const candidate=[a,b,c,d,e];
   if(!p.cities.every(city=>candidate.filter(r=>r.includes(city.id)).length===city.target))continue;
   const cost=candidate.reduce((sum,r,i)=>sum+r.filter(city=>!old.assignments[ids[i]].includes(city)).length,0);best=Math.min(best,cost);
  }
  assert.equal(p.changes.length,best);
 }
});
test('100 accounts / 15 cities and deterministic stress across population/weight changes',()=>{
 let seed=17,previous;const random=()=>{seed=(seed*1664525+1013904223)>>>0;return seed};
 for(let turn=0;turn<80;turn++){
  const n=turn===0?100:1+random()%105,m=turn===0?15:1+random()%20,k=turn===0?3:1+random()%6;
  const p=reconcile({accounts:accounts(n),cities:cities(Array.from({length:m},()=>1+random()%1000)),limit:k,previous});invariant(p);previous=p;
 }
});
