'use strict';
const crypto=require('node:crypto'),automatic=require('./robeV5Assignment');
function settings(raw={}){
 const integer=(value,min,max,fallback)=>Number.isInteger(Number(value))?Math.max(min,Math.min(max,Number(value))):fallback;
 return {v5AssignmentMode:raw.v5AssignmentMode==='shared_groups'?'shared_groups':'automatic',
  v5AccountsPerGroup:integer(raw.v5AccountsPerGroup,3,50,6),v5MaxCitiesPerGroup:integer(raw.v5MaxCitiesPerGroup,1,3,2)};
}
const groupId=row=>'group_'+crypto.createHash('sha256').update(JSON.stringify(row.slice().sort())).digest('hex').slice(0,24);
function freshPartitions(cities,count,limit){
 const sizes=Array.from({length:count},(_,i)=>Math.floor(cities.length/count)+(i<cities.length%count?1:0));
 const groups=Array.from({length:count},()=>[]),loads=Array(count).fill(0);
 for(const city of cities.slice().sort((a,b)=>b.weight-a.weight||a.id.localeCompare(b.id,'en'))){
  const available=groups.map((g,i)=>i).filter(i=>groups[i].length<sizes[i]);
  available.sort((a,b)=>loads[a]-loads[b]||sizes[a]-sizes[b]||a-b);
  groups[available[0]].push(city.id);loads[available[0]]+=city.weight;
 }
 if(groups.some(g=>!g.length||g.length>limit))throw Error('robe_v5_group_city_bounds');
 return groups.map(g=>g.sort());
}
function partition(cities,count,limit,previous){
 const valid=new Set(cities.map(c=>c.id)),seen=new Set(),weights=new Map(cities.map(c=>[c.id,c.weight]));
 const load=row=>row.reduce((n,c)=>n+(weights.get(c)||0),0);
 let rows=(previous?.mode==='shared_groups'?previous.groups||[]:[]).flatMap(g=>{
  const kept=g.cities.filter(c=>valid.has(c)&&!seen.has(c)&&seen.add(c)).sort();
  const result=[];for(let i=0;i<kept.length;i+=limit)result.push(kept.slice(i,i+limit));return result;
 });
 if(!rows.length)return freshPartitions(cities,count,limit);
 for(const city of cities.filter(c=>!seen.has(c.id))){
  const available=rows.map((g,i)=>i).filter(i=>rows[i].length<limit).sort((a,b)=>load(rows[a])-load(rows[b])||a-b);
  if(available.length){rows[available[0]].push(city.id);rows[available[0]].sort();}else rows.push([city.id]);
 }
 while(rows.length<count){
  const index=rows.map((g,i)=>i).filter(i=>rows[i].length>1).sort((a,b)=>load(rows[b])-load(rows[a])||rows[b].length-rows[a].length||a-b)[0];
  if(index===undefined)return freshPartitions(cities,count,limit);
  const split=rows[index].slice().sort((a,b)=>weights.get(b)-weights.get(a)||a.localeCompare(b,'en'));
  rows[index]=split.slice(1).sort();rows.push([split[0]]);
 }
 while(rows.length>count){
  const pairs=[];for(let a=0;a<rows.length;a++)for(let b=a+1;b<rows.length;b++)if(rows[a].length+rows[b].length<=limit)pairs.push({a,b,load:load(rows[a])+load(rows[b])});
  pairs.sort((a,b)=>a.load-b.load||a.a-b.a||a.b-b.b);
  if(!pairs.length)return freshPartitions(cities,count,limit);
  const {a,b}=pairs[0];rows[a]=[...rows[a],...rows[b]].sort();rows.splice(b,1);
 }
 // Do not strand one city with a small group when a balanced partition fits.
 const lower=Math.floor(cities.length/count),upper=Math.ceil(cities.length/count);
 if(rows.some(row=>row.length<lower||row.length>upper))return freshPartitions(cities,count,limit);
 return rows;
}
function proportionalQuotas(rows,n,minimum,oldCounts,ids){
 // Share accounts by city count, with a six-account floor whenever feasible.
 // The configured account count is a reference, never a hard upper bound.
 let lo=0,hi=n/Math.min(...rows.map(row=>row.length));
 for(let i=0;i<80;i++){
  const mid=(lo+hi)/2,total=rows.reduce((sum,row)=>sum+Math.max(minimum,mid*row.length),0);
  if(total<n)lo=mid;else hi=mid;
 }
 const ideal=rows.map(row=>{const value=Math.max(minimum,(lo+hi)/2*row.length);return Math.abs(value-Math.round(value))<1e-8?Math.round(value):value;});
 const quotas=ideal.map(Math.floor),extra=n-quotas.reduce((a,b)=>a+b,0);
 const candidates=rows.map((row,i)=>({i,fraction:ideal[i]-quotas[i],retained:oldCounts[i]-quotas[i]})).sort((a,b)=>b.fraction-a.fraction||b.retained-a.retained||ids[a.i].localeCompare(ids[b.i],'en'));
 for(const {i}of candidates.slice(0,extra))quotas[i]++;
 return quotas;
}
function reconcile({accounts=[],cities=[],previous=null,accountsPerGroup=6,maxCitiesPerGroup=2}={}){
 const config=settings({v5AssignmentMode:'shared_groups',v5AccountsPerGroup:accountsPerGroup,v5MaxCitiesPerGroup:maxCitiesPerGroup});
 accounts=[...new Set(accounts.map(String).filter(Boolean))].sort();
 const seen=new Set();cities=cities.map(c=>({id:automatic.key(c.id||c.city),label:String(c.label||c.city||c.id),weight:Number.isFinite(Number(c.weight))?Math.max(1,Number(c.weight)):1})).filter(c=>c.id&&!seen.has(c.id)&&seen.add(c.id)).sort((a,b)=>a.id.localeCompare(b.id,'en'));
 const n=accounts.length,m=cities.length,cap=config.v5MaxCitiesPerGroup;
 const preferredMinimum=Math.min(6,config.v5AccountsPerGroup);
 const count=Math.max(Math.ceil(m/cap),Math.min(m,Math.ceil(n/config.v5AccountsPerGroup),Math.max(1,Math.floor(n/preferredMinimum))));
 if(!n||!m||n<count*3)return {...automatic.reconcile({accounts,cities,previous}),groupFallbackReason:'insufficient_accounts_for_shared_groups',groupSettings:config};
 const signature=crypto.createHash('sha256').update(JSON.stringify(['shared-groups-proportional-v3',accounts,cities,config])).digest('hex');
 if(previous?.mode==='shared_groups'&&previous.signature===signature)return previous;
 const rows=partition(cities,count,cap,previous),ids=rows.map(groupId);
 const oldCounts=ids.map(id=>previous?.groups?.find(g=>g.id===id)?.accounts.filter(a=>accounts.includes(a)).length||0);
 const minimum=Math.min(preferredMinimum,Math.floor(n/count));
 const quotas=proportionalQuotas(rows,n,minimum,oldCounts,ids);
 const memory=previous?.remembered||previous?.assignments||{};
 const initial=Object.fromEntries(accounts.map(account=>{
  const old=new Set(memory[account]||[]),ranks=rows.map((row,i)=>({i,matches:row.filter(c=>old.has(c)).length})).sort((a,b)=>b.matches-a.matches||ids[a.i].localeCompare(ids[b.i],'en'));
  return [account,ranks[0].matches?[ids[ranks[0].i]]:[]];
 }));
 const groupPlan=automatic.reconcile({accounts,cities:ids.map((id,i)=>({id,label:id,weight:quotas[i]})),previous:previous?.mode==='shared_groups'?previous.groupPlan:{assignments:initial}});
 const assignments=Object.fromEntries(accounts.map(account=>{const index=ids.indexOf(groupPlan.assignments[account]?.[0]);if(index<0)throw Error('robe_v5_group_account_unassigned');return [account,rows[index].slice()];}));
 const groups=rows.map((row,i)=>({id:ids[i],cities:row,accounts:accounts.filter(a=>groupPlan.assignments[a][0]===ids[i])}));
 if(groups.some((g,i)=>g.accounts.length!==quotas[i]||g.accounts.length<minimum||g.cities.length>cap))throw Error('robe_v5_group_assignment_bounds');
 const counts=Object.fromEntries(cities.map(c=>[c.id,0]));for(const row of Object.values(assignments))for(const city of row)counts[city]++;
 const changes=accounts.flatMap(account=>assignments[account].filter(city=>!(memory[account]||[]).includes(city)).map(city=>({account,city})));
 const removedLinks=Object.entries(previous?.assignments||{}).flatMap(([account,row])=>row.filter(city=>!(assignments[account]||[]).includes(city)).map(city=>({account,city})));
 const remembered={...memory,...assignments},active=new Set(accounts),removed=Object.keys(remembered).filter(a=>!active.has(a));for(const a of removed.slice(0,Math.max(0,removed.length-1000)))delete remembered[a];
 return {version:2,signature,mode:'shared_groups',eligibleCount:n,cityCount:m,feasible:true,coverageDegraded:false,
  accountsPerGroup:config.v5AccountsPerGroup,maxCitiesPerGroup:cap,groupSettings:config,groups,groupPlan,groupBalancePolicy:'proportional_city_count_v1',
  baseCitiesPerAccount:Math.min(...rows.map(g=>g.length)),effectiveLimit:Math.max(...rows.map(g=>g.length)),
  minimumAccountsPerCity:minimum,targetAccountsPerCity:Math.min(6,config.v5AccountsPerGroup),totalLinks:Object.values(counts).reduce((a,b)=>a+b,0),
  weightsDiffer:cities.some(c=>c.weight!==cities[0].weight),weightCountsConstrained:false,
  cities:cities.map(c=>({...c,ideal:counts[c.id],lower:counts[c.id],upper:counts[c.id],target:counts[c.id],accounts:counts[c.id]})),
  assignments,remembered,changes,removedLinks,revision:(previous?.revision||0)+1};
}
module.exports={settings,reconcile};
