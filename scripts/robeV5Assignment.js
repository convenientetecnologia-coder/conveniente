'use strict';
const crypto=require('node:crypto');
const key=value=>String(value||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/\s+/g,' ').trim();
function limits(n,m,requested=3){
 const minimumAccountsPerCity=Math.min(3,n);
 const minimum=n>0?Math.ceil(m*minimumAccountsPerCity/n):null;
 const desired=requested==='all'?m:Math.max(1,Math.floor(Number(requested)||3));
 const baseCitiesPerAccount=Math.min(m,desired),totalLinks=n&&m?Math.max(n*baseCitiesPerAccount,m*minimumAccountsPerCity):0;
 const effectiveLimit=n&&m?Math.ceil(totalLinks/n):0;
 return {baseCitiesPerAccount,totalLinks,minimumAccountsPerCity,targetAccountsPerCity:3,coverageDegraded:n<3,minimumLimit:minimum,threeAccountCoverageLimit:n>=3?Math.ceil(3*m/n):null,recommendedLimit:n&&m?Math.min(m,Math.max(3,minimum)):null,requestedLimit:requested,effectiveLimit,autoRaised:!!minimum&&minimum>desired,validLimits:n?Array.from({length:m},(_,i)=>i+1).filter(k=>k>=minimum):[]};
}
// Continuous proportional quotas constrained to min(3,N) through N accounts.
function targets(weights,n,k,total=n*k){
 const m=weights.length,lower=Math.min(3,n);
 if(total===m*lower)return weights.map(()=>lower);
 if(total===n*m)return weights.map(()=>n);
 let lo=0,hi=total/Math.min(...weights);
 for(let i=0;i<80;i++){
  const mid=(lo+hi)/2,sum=weights.reduce((s,w)=>s+Math.min(n,Math.max(lower,mid*w)),0);
  if(sum<total)lo=mid;else hi=mid;
 }
 return weights.map(w=>{const v=Math.min(n,Math.max(lower,(lo+hi)/2*w));return Math.abs(v-Math.round(v))<1e-8?Math.round(v):v});
}
// Integer quotas remain monotone by weight. First minimize degree changes;
// among equally stable quotas, choose the nearest proportional rounding.
function integerQuotas(cities,ideal,counts,total){
 const floors=ideal.map(Math.floor),groups=new Map(),needed=total-floors.reduce((a,b)=>a+b,0);
 ideal.forEach((v,i)=>{if(Math.ceil(v)>floors[i]){const group=groups.get(floors[i])||[];group.push(i);groups.set(floors[i],group)}});
 let states=new Map([[0,{loss:0,error:0n,extra:[]}]]);
 for(const [,members]of [...groups].sort((a,b)=>a[0]-b[0])){
  members.sort((a,b)=>cities[b].weight-cities[a].weight||((counts[cities[b].id]||0)-floors[b])-((counts[cities[a].id]||0)-floors[a])||cities[a].id.localeCompare(cities[b].id,'en'));
  const next=new Map();
  for(const [used,prior]of states)for(let take=0;take<=members.length&&used+take<=needed;take++){
   let loss=prior.loss,error=prior.error;
   members.forEach((i,j)=>{const q=floors[i]+(j<take?1:0);loss+=Math.abs(q-(counts[cities[i].id]||0));error+=BigInt(Math.round(Math.abs(q-ideal[i])*1e9))});
   const candidate={loss,error,extra:[...prior.extra,...members.slice(0,take)]},old=next.get(used+take);
   if(!old||loss<old.loss||loss===old.loss&&error<old.error)next.set(used+take,candidate);
  }
  states=next;
 }
 const result=states.get(needed);if(!result)throw Error('robe_v5_integer_quota_infeasible');
 const raised=new Set(result.extra);return floors.map((v,i)=>v+(raised.has(i)?1:0));
}
// Integral min-cost flow: retaining links dominates all stable tie-break costs.
// Filling every city's lower quota dominates ALL possible assignment changes.
function assign(accounts,cities,bounds,k,previous,total,base,existing){
 const n=accounts.length,m=cities.length,source=n+m,sink=source+1,g=Array.from({length:sink+1},()=>[]),links=[];
 const edge=(u,v,cap,cost)=>{cost=BigInt(cost);const a={to:v,rev:g[v].length,cap,cost},b={to:u,rev:g[u].length,cap:0,cost:-cost};g[u].push(a);g[v].push(b);return a};
 const weights=new Map(cities.map(c=>[c.id,BigInt(Math.round(c.weight*1000000))]));
 const maxWeight=[...weights.values()].reduce((a,b)=>a>b?a:b,0n);
 const digit=BigInt(total)*((BigInt(m+k)*maxWeight)+BigInt(n*k+1024))+1n;
 // Exact lexicographic costs, with no floating-point blending of priorities:
 // quotas; retained links; extra receiver load; retained city weight; history; tie.
 const historyCost=digit,retainCost=digit**2n,loadCost=digit**3n,newEdgeCost=digit**4n,priority=digit**5n;
 for(let a=0;a<n;a++){
  const old=new Set(previous[accounts[a]]||[]),surviving=Object.hasOwn(existing,accounts[a]);
  const load=[...old].reduce((sum,id)=>sum+(weights.get(id)||0n),0n);
  edge(source,a,base,-priority);
  for(let extra=0;extra<k-base;extra++)edge(source,a,1,(load+BigInt(extra)*maxWeight)*loadCost);
  links[a]=cities.map((c,j)=>{
   const retained=old.has(c.id),changed=surviving&&!retained;
   const preserveHeavy=surviving&&retained?(maxWeight-weights.get(c.id))*retainCost:0n;
   const restoreHistory=!surviving&&old.size&&!retained?historyCost:0n;
   const tie=retained?0n:BigInt(crypto.createHash('sha256').update(accounts[a]+'\0'+c.id).digest().readUInt32BE(0)%1024);
   return edge(a,n+j,1,(changed?newEdgeCost:0n)+preserveHeavy+restoreHistory+tie);
  });
 }
 for(let j=0;j<m;j++){edge(n+j,sink,bounds[j].lower,-priority);edge(n+j,sink,bounds[j].upper-bounds[j].lower,0)}
 let flow=0;
 while(flow<total){
  const dist=Array(g.length).fill(null),parent=Array(g.length),inQueue=Array(g.length).fill(false),q=[source];dist[source]=0n;inQueue[source]=true;
  for(let at=0;at<q.length;at++){
   const u=q[at];inQueue[u]=false;
   for(let e=0;e<g[u].length;e++){const r=g[u][e];if(r.cap>0&&(dist[r.to]===null||dist[r.to]>dist[u]+r.cost)){dist[r.to]=dist[u]+r.cost;parent[r.to]=[u,e];if(!inQueue[r.to]){q.push(r.to);inQueue[r.to]=true}}}
  }
  if(!parent[sink])throw Error('robe_v5_assignment_infeasible');
  for(let v=sink;v!==source;){const [u,e]=parent[v],r=g[u][e];r.cap--;g[v][r.rev].cap++;v=u}flow++;
 }
 const result=Object.fromEntries(accounts.map((id,a)=>[id,cities.filter((c,j)=>links[a][j].cap===0).map(c=>c.id)]));
 for(const row of Object.values(result))if(row.length<base||row.length>k)throw Error('robe_v5_account_limit_invariant');
 const counts=Object.fromEntries(cities.map(c=>[c.id,0]));for(const row of Object.values(result))for(const id of row)counts[id]++;
 cities.forEach((c,j)=>{if(counts[c.id]<bounds[j].lower||counts[c.id]>bounds[j].upper)throw Error('robe_v5_quota_invariant')});
 return {assignments:result,counts};
}
function reconcile({accounts=[],cities=[],limit=3,previous=null}={}){
 accounts=[...new Set(accounts.map(String).filter(Boolean))].sort();
 const seen=new Set();cities=cities.map(c=>({id:key(c.id||c.city),label:String(c.label||c.city||c.id),weight:Number.isFinite(Number(c.weight))?Math.max(1,Number(c.weight)):1})).filter(c=>c.id&&!seen.has(c.id)&&seen.add(c.id)).sort((a,b)=>a.id.localeCompare(b.id,'en'));
 const policy=limits(accounts.length,cities.length,limit);
 policy.coverageMinimumLimit=policy.minimumLimit;
 policy.weightsDiffer=cities.some(c=>Math.abs(c.weight-cities[0].weight)>1e-9);
 // Three-account redundancy has priority. Extra weighted capacity is suggested,
 // not silently added when the configured limit already meets that guarantee.
 const suggested=accounts.length&&cities.length?Math.min(cities.length,Math.max(3,policy.minimumLimit)):0;
 const suggestedCoverage=cities.length?Math.min(3,accounts.length,Math.floor(accounts.length*suggested/cities.length)):0;
 policy.recommendedLimit=suggested||null;
 if(suggested&&policy.weightsDiffer&&suggestedCoverage===3&&suggested*accounts.length===3*cities.length&&suggested<cities.length)policy.recommendedLimit++;
 policy.weightCountsConstrained=accounts.length>0&&policy.weightsDiffer&&policy.totalLinks===cities.length*policy.minimumAccountsPerCity;
 const signature=crypto.createHash('sha256').update(JSON.stringify(['redundancy-monotone-load-v1',accounts,cities,limit])).digest('hex');
 if(previous?.version===1&&previous.signature===signature)return previous;
 const ideal=accounts.length&&cities.length?targets(cities.map(c=>c.weight),accounts.length,policy.effectiveLimit,policy.totalLinks):[];
 const bounds=ideal.map(v=>({lower:Math.floor(v),upper:Math.ceil(v)}));
 const memory=previous?.remembered||previous?.assignments||{};
 const oldCounts={};for(const id of accounts)for(const city of previous?.assignments?.[id]||[])oldCounts[city]=(oldCounts[city]||0)+1;
 const quotas=ideal.length?integerQuotas(cities,ideal,oldCounts,policy.totalLinks):[];
 const exactBounds=quotas.map(q=>({lower:q,upper:q}));
 const solution=ideal.length?assign(accounts,cities,exactBounds,policy.effectiveLimit,memory,policy.totalLinks,policy.baseCitiesPerAccount,previous?.assignments||{}):{assignments:{},counts:{}};
 // Preserve the order shown on the card; replacing Z never reshuffles X and Y.
 for(const id of accounts){const chosen=solution.assignments[id]||[];solution.assignments[id]=[...(memory[id]||[]).filter(c=>chosen.includes(c)),...chosen.filter(c=>!(memory[id]||[]).includes(c))]}
 const changes=accounts.flatMap(id=>{const before=memory[id]||[],after=solution.assignments[id]||[];return after.filter(c=>!before.includes(c)).map(city=>({account:id,city}))});
 const remembered={...memory,...solution.assignments};
 // Bound history to accounts still present or the latest 1000 removed accounts.
 const active=new Set(accounts),removed=Object.keys(remembered).filter(a=>!active.has(a));for(const a of removed.slice(0,Math.max(0,removed.length-1000)))delete remembered[a];
 return {version:1,signature,...policy,eligibleCount:accounts.length,cityCount:cities.length,feasible:!!accounts.length&&!!cities.length,cities:cities.map((c,i)=>({...c,ideal:ideal[i]??0,lower:bounds[i]?.lower??0,upper:bounds[i]?.upper??0,target:quotas[i]??0,accounts:solution.counts[c.id]||0})),assignments:solution.assignments,remembered,changes,revision:(previous?.revision||0)+1};
}
module.exports={key,limits,targets,reconcile};
