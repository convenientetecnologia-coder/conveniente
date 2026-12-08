'use strict';
const fs=require('node:fs'),path=require('node:path');
const TERMINAL=new Set(['ready','blocked','deferred']);
function pending(desired,name){
 const batch=desired?._openAll,want=desired?.perfis?.[name];
 return batch?.active===true&&batch.mode==='proxy_bootstrap'&&Array.isArray(batch.queue)&&batch.queue.includes(name)&&
  want?.active===true&&!want.provisioningPending&&!want.humanHold&&!TERMINAL.has(batch.progress?.[name]?.state);
}
function reader({read=()=>JSON.parse(fs.readFileSync(path.join(__dirname,'../../dados/desired.json'),'utf8')),clock=Date.now,cacheMs=1000}={}){
 let until=0,snapshot=null;
 return name=>{const now=clock();if(now>=until){until=now+cacheMs;try{snapshot=read()}catch{snapshot=null}}return pending(snapshot,name)};
}
module.exports={pending,reader};
