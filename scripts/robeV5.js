'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const planner=require('./robeV5Assignment');
const root=path.join(__dirname,'..','dados');
let rosterCache=null,rosterAt=0;
let rebalanceTimer=null;
function startRebalancer({setTimer=setInterval}={}){
 if(rebalanceTimer)return rebalanceTimer;
 let running=false,lastError=null;
 rebalanceTimer=setTimer(async()=>{
  if(running)return;running=true;
  try{
   if(require('./serverConfig').readServerConfigEffective().robe?.workMode==='v5_accounts')await require('./robe').syncRobeV5Assignments({force:true});
   lastError=null;
  }catch(error){if(lastError!==error.message){lastError=error.message;require('./logger').warn('[ROBE][v5] rebalance_failed',{error:lastError});}}
  finally{running=false}
 },5000);
 rebalanceTimer.unref?.();return rebalanceTimer;
}
async function roster({fresh=false}={}){
 if(!fresh&&rosterCache&&Date.now()-rosterAt<3000)return rosterCache;
 const store=require('./fileStore'),desired=store.readJsonSafe(store.desiredPath,{perfis:{}});
 const profiles=store.loadPerfisJson(),known=readState().v5?.plan?.assignments||{};
 const rows=await Promise.all(profiles.map(async p=>{
  const id=String(p?.nome||'');if(!id)return null;
  try{const m=await require('./manifestStore').read(id);if(!m)return known[id]?id:null;
   const f=m.accountFlags||{},want=desired.perfis?.[id];
   if(require('./terminalAccountPolicy').reason(f)||f.loginRequired===true||want?.provisioningPending===true||require('./marketplaceIdentityState').state(m).pending)return null;
   return id;
  }catch{return known[id]?id:null}
 }));
 rosterCache=rows.filter(Boolean);rosterAt=Date.now();return rosterCache;
}
function cityPlan(state,cfg){
 const rows=state.lastBlock?.rows||state.meta?.rows||[],weights=new Map(rows.map(r=>{
  const raw=Number(r.weight),count=Number(r.count);
  return [planner.key(r.city),Number.isFinite(raw)&&raw>0?raw:Number.isFinite(count)&&count>0?count:1];
 }));
 const cities=(cfg.robe?.cidadesExtrasGlobais||[]).map(city=>({id:planner.key(city),label:city,weight:weights.get(planner.key(city))||1}));
 // The assignment planner clamps weights to one; scale together so fractional
 // calculated weights retain their ratio instead of being flattened by that floor.
 const unit=Math.min(1,...cities.map(c=>c.weight));
 return cities.map(c=>({...c,weight:c.weight/unit}));
}
function ensureCitySlots(calc){
 if(!calc?.ok)return calc;
 const rows=(calc.rows||[]).map(r=>({...r}));
 for(const row of rows.filter(r=>!(r.count>0))){
  const donor=rows.filter(r=>r.count>1).sort((a,b)=>b.count-a.count||b.weight-a.weight)[0];
  if(donor)donor.count--;row.count=1;
 }
 return {...calc,rows,countsByCity:Object.fromEntries(rows.map(r=>[r.city,r.count]))};
}
function reconcile(state,cfg,accounts){
 const old=state.v5?.plan;
 const plan=assignmentPlan(state,cfg,accounts);
 if(plan!==old){
  state.v5={...state.v5,plan,changedAt:Date.now()};
  if(plan.changes.length||plan.removedLinks.length||old?.effectiveLimit!==plan.effectiveLimit||old?.mode!==plan.mode){
   const history=state.v5.history||[];
   state.v5.history=[...history,{at:Date.now(),revision:plan.revision,mode:plan.mode,minimum:plan.baseCitiesPerAccount,maximum:plan.effectiveLimit,eligible:plan.eligibleCount,changes:plan.changes,removedLinks:plan.removedLinks}].slice(-32);
  }
 }
 return plan;
}
function installBlock(state,block){
 const templates={};
 for(const slot of block.queue){const id=planner.key(slot.city);(templates[id]||(templates[id]=[])).push(slot)}
 const old=state.v5||{},pools={};
 for(const [id,slots]of Object.entries(templates)){
  const hash=crypto.createHash('sha256').update(JSON.stringify(slots)).digest('hex');
  pools[id]=old.pools?.[id]?.hash===hash?old.pools[id]:{hash,template:slots,pending:slots.slice(),cycles:0};
 }
 state.v5={...old,pools,blockAt:block.planGeneratedAt};
}
async function recoveryCity(nome,cfg){
 const man=await require('./manifestStore').read(nome),f=man?.accountFlags||{};
 const store=require('./fileStore'),want=store.readJsonSafe(store.desiredPath,{perfis:{}}).perfis?.[nome];
 const identity=require('./marketplaceIdentityState').state(man||{});
 if(!man||!store.loadPerfisJson().some(p=>p.nome===nome)||!identity.pending||identity.holdUntil>Date.now()||require('./terminalAccountPolicy').reason(f)||f.loginRequired===true||want?.provisioningPending)return null;
 const cities=cityPlan(readState(),cfg),valid=new Set(cities.map(c=>c.id));
 const remembered=readState().v5?.plan?.remembered?.[nome]||[];
 return [identity.city,man.lastRobeSubmission?.city,...remembered,...cities.slice().sort((a,b)=>b.weight-a.weight).map(c=>c.id)].map(planner.key).find(id=>valid.has(id))||null;
}
function take(state,cfg,accounts,nome,{recoveryCity:probeCity=null,batch=null}={}){
 const plan=reconcile(state,cfg,accounts),recovery=!!probeCity&&!plan.assignments[nome]?.length;
 const allowed=recovery&&plan.cities.some(c=>c.id===probeCity)?[probeCity]:plan.assignments[nome];
 if(!allowed?.length)throw Error('robe_v5_account_not_eligible');
 const cities=new Map(plan.cities.map(c=>[c.id,c]));
 const available=allowed.filter(id=>state.v5.pools?.[id]?.template?.length);
 if(!available.length)return null;
 const meters=state.v5.meters||(state.v5.meters={});
 for(const id of Object.keys(meters))if(!plan.assignments[id])delete meters[id];
 const groups=plan.groups||[],sharedMeters=state.v5.groupMeters||(state.v5.groupMeters={});
 for(const id of Object.keys(sharedMeters))if(!groups.some(g=>g.id===id))delete sharedMeters[id];
 const group=!recovery&&groups.find(g=>g.accounts.includes(nome));
 // One persistent balance for the entire group: varying account/batch order
 // cannot repeatedly reset the smaller city's share or overfavor the first city.
 const ledger=group?sharedMeters:meters,key=group?group.id:nome;
 const credit=ledger[key]||(ledger[key]={});
 for(const id of Object.keys(credit))if(!allowed.includes(id))delete credit[id];
 // Share each city's V4 weight among its assigned accounts; bounded smooth WRR.
 const rates=available.map(id=>cities.get(id).weight/Math.max(1,cities.get(id).accounts));
 const sum=rates.reduce((a,b)=>a+b,0);
 available.forEach((id,i)=>credit[id]=Math.max(-available.length,Math.min(available.length,Number(credit[id])||0))+rates[i]/sum);
 const id=available.reduce((best,id)=>credit[id]>credit[best]+1e-12?id:best,available[0]);credit[id]-=1;
 const pool=state.v5.pools[id];
 if(!pool.pending.length){pool.pending=pool.template.slice();pool.cycles++;}
 let index=0;
 if(batch){
  // Consume the actual V4 fleet slots, with bounded weighted deficit ordering.
  // Equal fleets rotate P/M/G; highly unequal fleets retain their proportions.
  const all=state.v5.sizeMeters||(state.v5.sizeMeters={});
  for(const account of Object.keys(all))if(!plan.assignments[account])delete all[account];
  const account=all[nome]||(all[nome]={});
  for(const city of Object.keys(account))if(!allowed.includes(city))delete account[city];
  const meter=account[id]||(account[id]={});
  const weights={};for(const slot of pool.template)weights[slot.size]=(weights[slot.size]||0)+1;
  for(const size of Object.keys(weights))meter[size]=Math.max(-1,Math.min(1,Number(meter[size])||0))+weights[size]/pool.template.length;
  const sizes=[...new Set(pool.pending.map(slot=>slot.size))];
  const size=sizes.reduce((best,s)=>meter[s]>meter[best]+1e-12?s:best,sizes[0]);
  meter[size]-=1;index=pool.pending.findIndex(slot=>slot.size===size);
 }
 const [slot]=pool.pending.splice(index,1);state.consumedTotal=(state.consumedTotal||0)+1;
 return {...slot,v5AssignmentRevision:plan.revision,v5CityCycleExhausted:pool.pending.length===0,v5IdentityRecovery:recovery};
}
function view(state,cfg,accounts){
 const plan=assignmentPlan(state,cfg,accounts);
 const labels=Object.fromEntries(plan.cities.map(c=>[c.id,c.label]));
 return {...plan,...(plan.groups?{groups:plan.groups.map(g=>({...g,cities:g.cities.map(c=>labels[c])}))}:{}),assignments:Object.fromEntries(Object.entries(plan.assignments).map(([id,cities])=>[id,cities.map(c=>labels[c])])),persisted:plan.signature===state.v5?.plan?.signature,hasV4Plan:!!state.v5?.blockAt};
}
function assignmentPlan(state,cfg,accounts){
 const input={accounts,cities:cityPlan(state,cfg),previous:state.v5?.plan};
 return cfg.robe?.v5AssignmentMode==='shared_groups'?require('./robeV5GroupedAssignment').reconcile({...input,accountsPerGroup:cfg.robe.v5AccountsPerGroup,maxCitiesPerGroup:cfg.robe.v5MaxCitiesPerGroup}):planner.reconcile(input);
}
function readState(){try{return JSON.parse(fs.readFileSync(path.join(root,'robe_v2_queue.json'),'utf8'))}catch{return {}}}
module.exports={startRebalancer,roster,recoveryCity,ensureCitySlots,cityPlan,reconcile,installBlock,take,view,readState};
