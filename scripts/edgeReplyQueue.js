'use strict';
const fs=require('node:fs'),path=require('node:path');
const MAX_AGE_MS=60*60*1000;
function key(row){return JSON.stringify([row.nome,String(row.client_message_id||row.id||'')]);}
function issuedAt(row){
 const native=require('./virtusDeliveryLifetime').issuedAtOf(row);
 const ts=Number(row.first_queued_at||row.ts);
 return native||Number.isFinite(ts)&&ts>0&&ts||0;
}
function expired(row,now=Date.now()){const at=issuedAt(row);return at>0&&now-at>MAX_AGE_MS;}
function compact({file,cursorFile,now=Date.now(),isDone=()=>false,onExpired=()=>{},onRemoved=()=>{}}){
 if(!fs.existsSync(file))return {skipped:true,reason:'no_outbox'};
 const stat=fs.statSync(file);if(stat.size>64*1024*1024)throw Error('reply_compaction_size_limit');
 const raw=fs.readFileSync(file),cursor=fs.existsSync(cursorFile)?JSON.parse(fs.readFileSync(cursorFile,'utf8')||'{}'):{offset:0},offset=Number(cursor.offset)||0;
 if(offset<0||offset>raw.length)throw Error('reply_compaction_cursor_invalid');
 // Never discard an append interrupted before its newline.
 if(raw.length&&raw[raw.length-1]!==10)return {skipped:true,reason:'partial_record'};
 const origins=new Map(),pending=new Map();let pos=0,records=0,duplicates=0,invalid=0;
 for(const line of raw.toString('utf8').split('\n')){
  const start=pos;pos+=Buffer.byteLength(line)+1;if(!line.trim())continue;
  let row;try{row=JSON.parse(line);}catch{throw Error('reply_compaction_invalid_record');}
  if(row.type!=='delta_reply'||!row.nome||!row.id)throw Error('reply_compaction_invalid_record');
  const k=key(row),at=issuedAt(row);if(at&&(!origins.has(k)||at<origins.get(k)))origins.set(k,at);
  if(start<offset)continue;
  records++;if(pending.has(k)){
   const previous=pending.get(k);
   if(previous.thread_key!==row.thread_key||previous.texto_resposta!==row.texto_resposta)throw Error('reply_compaction_identity_conflict');
   duplicates++;
  }
  pending.set(k,row);
 }
 const keep=[],expiredRows=[],removed=[];let delivered=0;
 for(const [k,row]of pending){
  const at=origins.get(k);if(at)row.first_queued_at=at;
  if(isDone(row)){delivered++;removed.push(row);continue;}
  if(expired(row,now)){expiredRows.push(row);removed.push(row);continue;}
  keep.push(row);
 }
 const next=keep.map(row=>JSON.stringify(row)+'\n').join(''),tmp=file+'.compact.'+process.pid;
 // Rewinding before atomic replacement can only replay old bytes after a crash;
 // receipts/client IDs prevent replayed jobs from sending twice. Never skip new bytes.
 fs.mkdirSync(path.dirname(cursorFile),{recursive:true});
 fs.writeFileSync(tmp,next,{mode:0o600});
 const cursorTmp=cursorFile+'.compact.'+process.pid;
 fs.writeFileSync(cursorTmp,JSON.stringify({offset:0}),{mode:0o600});fs.renameSync(cursorTmp,cursorFile);
 fs.renameSync(tmp,file);
 for(const row of removed)onRemoved(row);
 for(const row of expiredRows)onExpired(row);
 return {records,duplicates,delivered,expired:expiredRows.length,remaining:keep.length,invalid,oldBytes:raw.length,newBytes:Buffer.byteLength(next)};
}
module.exports={key,issuedAt,expired,compact,MAX_AGE_MS};

