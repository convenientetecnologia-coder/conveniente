'use strict';
// Index is the single writer; workers only read this small, atomic projection.
// It is scheduling metadata, never a delivery receipt or an alternative outbox.
const fs=require('node:fs'),path=require('node:path');
function create({file=path.join(__dirname,'../dados/edge_delta_reply/pending-routes.json'),clock=Date.now,cacheMs=200}={}){
 let cached=null,checkedAt=-Infinity;
 function read(fresh=false){
  if(!fresh&&cached&&clock()-checkedAt>=0&&clock()-checkedAt<cacheMs)return cached;
  let state;
  try{state=JSON.parse(fs.readFileSync(file,'utf8'));}
  catch(error){if(error.code!=='ENOENT')throw error;state={version:1,entries:[]};}
  if(state.version!==1||!Array.isArray(state.entries)||state.entries.some(r=>!r||typeof r.id!=='string'||typeof r.account!=='string'||typeof r.clientId!=='string'))throw Error('virtus_pending_state_invalid');
  cached=state;checkedAt=clock();return state;
 }
 function write(entries){
  const state={version:1,entries},tmp=file+'.'+process.pid+'.tmp';
  fs.mkdirSync(path.dirname(file),{recursive:true});
  try{fs.writeFileSync(tmp,JSON.stringify(state),{mode:0o600});fs.renameSync(tmp,file);}
  catch(error){try{fs.unlinkSync(tmp)}catch{}throw error;}
  cached=state;checkedAt=clock();
 }
 function mark(record){
  const id=String(record?.id||'').trim(),account=String(record?.nome||record?.account_login||'').trim();
  if(!id||!account)return false;
  const clientId=String(record.client_message_id||id),state=read(true);
  if(state.entries.some(r=>r.id===id&&r.account===account&&r.clientId===clientId))return true;
  write([...state.entries.filter(r=>r.id!==id),{id,account,clientId}]);return true;
 }
 function settle(id){
  const state=read(true),row=state.entries.find(r=>r.id===String(id));if(!row)return false;
  write(state.entries.filter(r=>r.account!==row.account||r.clientId!==row.clientId));return true;
 }
 function hasPending(account){
  try{return read().entries.some(r=>r.account===String(account));}
  catch{return true;} // An unreadable scheduling projection skips routes only.
 }
 return{mark,settle,hasPending};
}
module.exports={create,...create()};
