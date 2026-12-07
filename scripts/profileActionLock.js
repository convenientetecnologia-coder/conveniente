'use strict';
const {AsyncLocalStorage}=require('node:async_hooks');

// One action per profile. Nested work keeps the same owner and propagates
// failures; it must never requeue behind the promise that is awaiting it.
function createProfileActionLock({onWait=null,waitNoticeMs=5000}={}){
 const owners=new AsyncLocalStorage(),pending=new Map(),active=new Map();
 async function run(nome,fn){
  if(!nome)return fn();
  const inherited=owners.getStore();
  if(inherited?.nome===nome&&inherited.active)return fn();
  const queued=pending.has(nome),previous=pending.get(nome)||Promise.resolve();
  const queuedAt=Date.now(),stack=onWait?new Error().stack.split('\n').slice(2,7).join('\n'):null;
  let release;
  const gate=new Promise(resolve=>{release=resolve});
  const tail=previous.then(()=>gate);
  pending.set(nome,tail);
  const owner={nome,active:true,startedAt:0,stack};let notice;
  if(queued&&onWait){notice=setTimeout(()=>{const held=active.get(nome);try{onWait({nome,waitedMs:Date.now()-queuedAt,heldMs:held?.startedAt?Date.now()-held.startedAt:null,ownerStack:held?.stack||null,waitingStack:stack})}catch{}},waitNoticeMs);notice.unref?.();}
  try{
   await previous;
   clearTimeout(notice);owner.startedAt=Date.now();active.set(nome,owner);
   return await owners.run(owner,fn);
  }finally{
   clearTimeout(notice);if(active.get(nome)===owner)active.delete(nome);
   owner.active=false;
   release();
   if(pending.get(nome)===tail)pending.delete(nome);
  }
 }
 return {run,pendingCount:()=>pending.size};
}
module.exports={createProfileActionLock};
