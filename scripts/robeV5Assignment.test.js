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
test('automatic redundancy shrinks city counts as accounts enter, down to one city each',()=>{
 let previous;
 for(const [n,k]of [[18,3],[9,6],[6,9],[4,14],[3,18],[2,18],[1,18],[2,18],[3,18],[4,14],[6,9],[9,6],[18,3],[27,2],[54,1],[200,1]]){
  const p=reconcile({accounts:accounts(n),cities:cities(Array(18).fill(1)),previous});invariant(p);assert.equal(p.effectiveLimit,k);assert.equal(p.mode,'automatic');previous=p;
 }
});
test('empty populations/cities report infeasible; legacy city limits cannot influence automatic plans',()=>{
 assert.equal(reconcile({cities:cities([1,2])}).feasible,false);
 const empty=reconcile({accounts:accounts(4)});assert.equal(empty.feasible,false);assert(Object.values(empty.assignments).every(row=>!row.length));
 const input={accounts:accounts(200),cities:cities(Array.from({length:20},(_,i)=>i+1))},p=reconcile(input);invariant(p);assert.equal(p.effectiveLimit,1);
 for(const limit of [1,3,20,'all'])assert.deepEqual(reconcile({...input,limit}),p);
 assert.equal(limits(17,18).totalLinks,54);
});
test('Mãe 2: minimum links guarantee three accounts per city without unnecessary dilution',()=>{
 const weights=[23,23,22,18,17,15,13,11,10,6,6,6,5,5,5,4,4,3];
 const p=reconcile({accounts:accounts(17),cities:cities(weights)});invariant(p);
 assert.equal(p.effectiveLimit,4);assert.equal(p.baseCitiesPerAccount,3);assert.equal(p.totalLinks,54);assert(p.cities.every(c=>c.accounts===3));assert(p.weightCountsConstrained);
 const same=reconcile({accounts:[...accounts(17)].reverse(),cities:[...cities(weights)].reverse(),previous:p});assert.equal(same,p);
});
test('20 cities / 200 accounts: one city per account, proportional surplus, minimum three per city',()=>{
 const p=reconcile({accounts:accounts(200),cities:cities(Array.from({length:20},(_,i)=>i+1))});invariant(p);
 assert.equal(p.totalLinks,200);assert.equal(p.effectiveLimit,1);assert(!p.weightCountsConstrained);assert.equal(p.cities[0].accounts,3);assert(p.cities[19].accounts>p.cities[0].accounts);
 assert(Object.values(p.assignments).every(row=>row.length===1));
});
test('20 cities / 1–7 accounts: three distinct accounts per city when possible, balanced load',()=>{
 for(let n=1;n<=7;n++){const p=reconcile({accounts:accounts(n),cities:cities(Array(20).fill(1))});invariant(p);assert(p.cities.every(c=>c.accounts===Math.min(3,n)));assert.equal(p.totalLinks,20*Math.min(3,n));if(n<=3)assert(Object.values(p.assignments).every(row=>row.length===20));}
});
test('small weight variation within the same rounding bounds preserves every link',()=>{
 const p=reconcile({accounts:accounts(40),cities:cities([10,20,30,40])});
 const next=reconcile({accounts:accounts(40),cities:cities([10.001,19.999,30,40]),previous:p});invariant(next);assert.deepEqual(next.assignments,p.assignments);assert.equal(next.changes.length,0);
});
test('addition and removal preserve unaffected city order and removed-account history',()=>{
 const base=reconcile({accounts:accounts(18),cities:cities([50,30,10,5,5])});
 const next=reconcile({accounts:accounts(16),cities:cities([40,20,10,15,15]),previous:base});invariant(next);
 for(const id of accounts(16)){const kept=base.assignments[id].filter(c=>next.assignments[id].includes(c));assert.deepEqual(next.assignments[id].slice(0,kept.length),kept);}
 assert.deepEqual(next.remembered['account-017'],base.assignments['account-017']);
 const returned=reconcile({accounts:accounts(18),cities:cities([40,20,10,15,15]),previous:next});invariant(returned);
});
test('18→17→18: only three extra receivers, lowest available load, then lowest-weight handoff',()=>{
 const cs=cities(Array.from({length:18},(_,i)=>i+1)),base=reconcile({accounts:accounts(18),cities:cs});
 const next=reconcile({accounts:accounts(17),cities:cs,previous:base});invariant(next);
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
 const returned=reconcile({accounts:accounts(18),cities:cs,previous:next});invariant(returned);
 for(const id of survivors)assert(returned.assignments[id].every(city=>next.assignments[id].includes(city)));
 let minimumRemovedWeight=Infinity;
 for(const a of next.assignments[donors[0]])for(const b of next.assignments[donors[1]])for(const c of next.assignments[donors[2]])if(new Set([a,b,c]).size===3)minimumRemovedWeight=Math.min(minimumRemovedWeight,weights[a]+weights[b]+weights[c]);
 const removedWeight=donors.reduce((sum,id)=>sum+next.assignments[id].filter(c=>!returned.assignments[id].includes(c)).reduce((n,c)=>n+weights[c],0),0);
 assert.equal(removedWeight,minimumRemovedWeight);
});
function combinations(a,k){if(!k)return [[]];return a.flatMap((x,i)=>combinations(a.slice(i+1),k-1).map(rest=>[x,...rest]));}
test('brute-force oracle: globally minimal changes for the stable weighted integer quotas',()=>{
 for(const [n,weights]of [[4,[3,5,7]],[7,[1,2]]]){
 const ids=accounts(n),cs=cities(weights),policy=limits(n,cs.length),rows=[...combinations(cs.map(c=>c.id),policy.baseCitiesPerAccount),...(policy.baseCitiesPerAccount===policy.effectiveLimit?[]:combinations(cs.map(c=>c.id),policy.effectiveLimit))];
 for(let seed=0;seed<35;seed++){
  const old={assignments:Object.fromEntries(ids.map((id,i)=>[id,rows[(seed*(i+1)+i)%rows.length]]))};
  const p=reconcile({accounts:ids,cities:cs,previous:old});invariant(p);let best=Infinity;
  function visit(candidate){if(candidate.length<n){for(const row of rows)visit([...candidate,row]);return}if(!p.cities.every(city=>candidate.filter(r=>r.includes(city.id)).length===city.target))return;
   const cost=candidate.reduce((sum,r,i)=>sum+r.filter(city=>!old.assignments[ids[i]].includes(city)).length,0);best=Math.min(best,cost);}
  visit([]);
  assert.equal(p.changes.length,best);
 }
 }
});
test('100 accounts / 15 cities and deterministic stress across population/weight changes',()=>{
 let seed=17,previous;const random=()=>{seed=(seed*1664525+1013904223)>>>0;return seed};
 for(let turn=0;turn<80;turn++){
  const n=turn===0?100:1+random()%105,m=turn===0?15:1+random()%20;
  const p=reconcile({accounts:accounts(n),cities:cities(Array.from({length:m},()=>1+random()%1000)),previous});invariant(p);previous=p;
 }
});
