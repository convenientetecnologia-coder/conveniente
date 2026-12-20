'use strict';
const cadence=require('./uiCadence');
function create({clock=Date.now,random=Math.random,sleep=ms=>new Promise(r=>setTimeout(r,ms))}={}){
 const accounts=new Map();
 function incoming(account,thread,{id,at=clock()}={}){
  const now=clock(),key=String(account||'')+'\0'+String(thread||'');
  for(const [k,v] of accounts)if(now-v.touchedAt>86400000)accounts.delete(k);
  const old=accounts.get(key);if(old&&id&&old.id===String(id))return old;
  if(old&&!id)return old;
  const detected=Number.isFinite(at)&&at>0?Math.min(now,at):now;
  const row={id:id?String(id):null,detectedAt:detected,readyAt:detected+15000+Math.floor(Math.max(0,Math.min(1-Number.EPSILON,Number(random())||0))*75001),touchedAt:now};
  accounts.delete(key);accounts.set(key,row);while(accounts.size>4096)accounts.delete(accounts.keys().next().value);return row;
 }
 async function wait(account,thread,page,{signal,guard=()=>require('./interactionLease').assert(page),onEvent=()=>{}}={}){
  const row=incoming(account,thread),started=clock(),remaining=Math.max(0,row.readyAt-started);
  if(remaining)await cadence.wait(page,remaining,{clock,sleep,signal,guard});
  guard();const out={detectedAt:row.detectedAt,readyAt:row.readyAt,waitedMs:clock()-started};try{onEvent({event:'virtus_reaction_ready',...out});}catch{}return out;
 }
 return {incoming,wait};
}
module.exports={create,...create()};
