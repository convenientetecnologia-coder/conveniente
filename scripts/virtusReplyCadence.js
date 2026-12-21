'use strict';
const cadence=require('./uiCadence');
const {createHash}=require('node:crypto');
const threadId=thread=>createHash('sha256').update(String(thread||'')).digest('hex');
function create({clock=Date.now,random=Math.random,sleep=ms=>new Promise(r=>setTimeout(r,ms)),readState=()=>null,saveState=()=>{}}={}){
 const accounts=new Map(),confirmedByAccount=new Map();
 function confirmations(account){
  const name=String(account||'');
  if(!confirmedByAccount.has(name)){
   let raw;try{raw=readState(name)}catch{}
   const rows=new Map(Object.entries(raw?.version===1?raw.replied||{}:{}).filter(([key,at])=>/^[a-f0-9]{64}$/.test(key)&&Number.isFinite(at)&&at>clock()-30*86400000&&at<=clock()+5000).slice(-4096));
   confirmedByAccount.set(name,rows);
   while(confirmedByAccount.size>256)confirmedByAccount.delete(confirmedByAccount.keys().next().value);
  }
  return confirmedByAccount.get(name);
 }
 function incoming(account,thread,{id,at=clock(),messageAt=at,ongoing=false}={}){
  const now=clock(),key=String(account||'')+'\0'+String(thread||'');
  for(const [k,v] of accounts)if(now-v.touchedAt>86400000)accounts.delete(k);
  const old=accounts.get(key);if(old&&id&&old.id===String(id))return old;
  if(old?.pending&&!id)return old;
  const detected=Number.isFinite(at)&&at>0?Math.min(now,at):now;
  const repliedAt=old?.repliedAt||confirmations(account).get(threadId(thread))||0;
  const kind=ongoing||repliedAt?'negotiation':now-Number(messageAt)>10*60000?'recovered_first':'first';
  const ranges={first:[5*60000,18*60000],recovered_first:[60000,180000],negotiation:[60000,300000]};
  const [min,max]=ranges[kind],delay=min+Math.floor(Math.max(0,Math.min(1-Number.EPSILON,Number(random())||0))*(max-min+1));
  const readyAt=old?.pending&&old.kind===kind?Math.min(old.readyAt,detected+delay):detected+delay;
  const row={id:id?String(id):null,kind,pending:true,repliedAt,detectedAt:old?.pending?Math.min(old.detectedAt,detected):detected,messageAt:Number(messageAt)||detected,readyAt,touchedAt:now};
  accounts.delete(key);accounts.set(key,row);while(accounts.size>4096)accounts.delete(accounts.keys().next().value);return row;
 }
 async function wait(account,thread,page,{signal,guard=()=>require('./interactionLease').assert(page),onEvent=()=>{}}={}){
  let row=incoming(account,thread);const started=clock();
  while(clock()<row.readyAt){await cadence.wait(page,Math.min(250,row.readyAt-clock()),{clock,sleep,signal,guard});row=accounts.get(String(account||'')+'\0'+String(thread||''))||row;}
  guard();const out={kind:row.kind,detectedAt:row.detectedAt,readyAt:row.readyAt,waitedMs:clock()-started};try{onEvent({event:'virtus_reaction_ready',...out});}catch{}return out;
 }
 function replied(account,thread,{at=clock()}={}){
  const key=String(account||'')+'\0'+String(thread||''),old=accounts.get(key);
  accounts.set(key,{...old,pending:false,repliedAt:at,touchedAt:clock(),id:null});while(accounts.size>4096)accounts.delete(accounts.keys().next().value);
  const rows=confirmations(account);
  for(const [id,time]of rows)if(time<=clock()-30*86400000)rows.delete(id);
  const id=threadId(thread);rows.delete(id);rows.set(id,at);while(rows.size>4096)rows.delete(rows.keys().next().value);
  saveState(String(account||''),{version:1,replied:Object.fromEntries(rows)});
 }
 function eligibility(account,thread){const row=incoming(account,thread);return {ready:clock()>=row.readyAt,retryAt:row.readyAt,kind:row.kind,detectedAt:row.detectedAt};}
 function hasPending(account){
  const prefix=String(account||'')+'\0';
  return [...accounts].some(([key,row])=>key.startsWith(prefix)&&row.pending&&clock()-row.touchedAt<60*60000);
 }
 return {incoming,wait,replied,eligibility,hasPending};
}
function statePath(account){
 if(!/^[a-z0-9_-]+$/i.test(account))throw Error('virtus_cadence_invalid_account');
 return require('node:path').join(__dirname,'../dados/perfis',account,'virtus_reply_cadence.json');
}
module.exports={create,...create({
 readState:account=>JSON.parse(require('node:fs').readFileSync(statePath(account),'utf8')),
 saveState:(account,state)=>{
  const fs=require('node:fs'),file=statePath(account),tmp=file+'.'+process.pid+'.tmp';
  try{fs.writeFileSync(tmp,JSON.stringify(state),{mode:0o600});fs.renameSync(tmp,file);}
  catch(error){try{fs.unlinkSync(tmp)}catch{}throw error;}
 }
})};
