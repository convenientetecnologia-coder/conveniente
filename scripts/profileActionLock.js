'use strict';
const {AsyncLocalStorage}=require('node:async_hooks');

// One action per profile. Nested work keeps the same owner and propagates
// failures; it must never requeue behind the promise that is awaiting it.
function createProfileActionLock(){
 const owners=new AsyncLocalStorage(),pending=new Map();
 async function run(nome,fn){
  if(!nome)return fn();
  const inherited=owners.getStore();
  if(inherited?.nome===nome&&inherited.active)return fn();
  const previous=pending.get(nome)||Promise.resolve();
  let release;
  const gate=new Promise(resolve=>{release=resolve});
  const tail=previous.then(()=>gate);
  pending.set(nome,tail);
  const owner={nome,active:true};
  try{
   await previous;
   return await owners.run(owner,fn);
  }finally{
   owner.active=false;
   release();
   if(pending.get(nome)===tail)pending.delete(nome);
  }
 }
 return {run,pendingCount:()=>pending.size};
}
module.exports={createProfileActionLock};
