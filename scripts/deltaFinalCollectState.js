'use strict';
const fs=require('node:fs'),path=require('node:path');
const FILE=path.join(__dirname,'../dados/delta_final_collect.json');
const captured=new Map();
function read(file=FILE){try{return JSON.parse(fs.readFileSync(file,'utf8'))}catch(e){if(e.code==='ENOENT')return {};throw e}}
function key(account,thread){return JSON.stringify([account,thread])}
function mark(account,thread,cutoff,file=FILE){
 if(!account||!/^\d{12,20}$/.test(thread)||!Number.isSafeInteger(cutoff))throw Error('final_collect_identity_invalid');
 const all=read(file),now=Date.now();
 for(const [k,v]of Object.entries(all))if(v<now-30*86400000)delete all[k];
 const k=key(account,thread);all[k]=Math.max(all[k]||0,cutoff);
 fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file+'.tmp',JSON.stringify(all));fs.renameSync(file+'.tmp',file);
}
function blocked(account,thread,issuedAt,file=FILE){
 const cutoff=read(file)[key(account,thread)];
 if(!cutoff)return false;
 return !Number.isFinite(issuedAt)||issuedAt<=cutoff;
}
function issuedAt(id){const m=String(id||'').match(/:(\d{13,16})$/);return m?Number(m[1]):null}
function capture(account,thread,message){
 if(!message||!message.text||!Number.isFinite(message.at)||message.direction==='outbound'||message.sender_id&&message.account_user_id&&message.sender_id===message.account_user_id)return;
 const k=key(account,thread),list=captured.get(k)||[];
 const identity=message.meta_message_id||message.dedup_meta_id||message.at+'\0'+message.text;
 if(!list.some(m=>m.identity===identity))list.push({identity,text:String(message.text).slice(0,4000),message_at:message.at,message_id:message.meta_message_id||message.dedup_meta_id||null});
 captured.delete(k);captured.set(k,list.slice(-80));
 while(captured.size>512)captured.delete(captured.keys().next().value);
}
function messages(account,thread,since){
 const rows=(Array.isArray(thread)?thread:[thread]).flatMap(t=>captured.get(key(account,t))||[]),unique=new Map();
 for(const m of rows)if(m.message_at>=since&&m.message_at<=Date.now()+5000)unique.set(m.identity,m);
 return [...unique.values()].sort((a,b)=>a.message_at-b.message_at).slice(-80).map(({identity,...m})=>m);
}
module.exports={mark,blocked,issuedAt,capture,messages};
