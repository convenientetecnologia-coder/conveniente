'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const FIELD='marketplaceRenewBatch';
const STATE=path.join(__dirname,'../dados/marketplace_renew_batch.json');
let tail=Promise.resolve();
function normalize(raw,now=Date.now()){
 if(!raw||!/^[0-9a-f-]{36}$/i.test(raw.batchId||''))throw Error('renew_batch_id_invalid');
 const date=String(raw.date||''),start=String(raw.start||''),end=String(raw.end||'');
 if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!/^([01]\d|2[0-3]):[0-5]\d$/.test(start)||!/^([01]\d|2[0-3]):[0-5]\d$/.test(end)||start===end)throw Error('renew_batch_window_invalid');
 const startAt=Date.parse(date+'T'+start+':00-03:00');
 if(!Number.isFinite(startAt)||new Intl.DateTimeFormat('en-CA',{timeZone:'America/Sao_Paulo'}).format(new Date(startAt))!==date)throw Error('renew_batch_date_invalid');
 const endAt=Date.parse(date+'T'+end+':00-03:00')+(end<start?86400000:0);
 const min=Number(raw.scrollDaysMin),max=Number(raw.scrollDaysMax);
 if(!Number.isInteger(min)||!Number.isInteger(max)||min<1||max>120||min>max)throw Error('renew_batch_days_invalid');
 const requestedAt=Number(raw.requestedAt);
 if(!Number.isFinite(requestedAt)||requestedAt>now+60000||requestedAt<now-7*86400000)throw Error('renew_batch_request_time_invalid');
 if(endAt<=now||startAt>now+31*86400000)throw Error('renew_batch_window_expired_or_too_far');
 return {batchId:raw.batchId,date,start,end,startAt,endAt,scrollDaysMin:min,scrollDaysMax:max,requestedAt};
}
function plan(nome,cfg){
 const hash=crypto.createHash('sha256').update(cfg.batchId+'|'+nome).digest();
 const from=Math.max(cfg.startAt,cfg.requestedAt),minutes=Math.max(1,Math.ceil((cfg.endAt-from)/60000));
 const dueAt=Math.min(cfg.endAt-1,from+(hash.readUInt32BE(0)%minutes)*60000);
 return {...cfg,dueAt,expiresAt:cfg.endAt,scrollDays:cfg.scrollDaysMin+hash.readUInt32BE(4)%(cfg.scrollDaysMax-cfg.scrollDaysMin+1),state:'pending',attempts:0};
}
function state(m,now=Date.now()){
 const b=m?.[FIELD];if(!b)return null;
 return {...b,state:['completed','failed','canceled'].includes(b.state)?b.state:now>=b.expiresAt?'expired':b.state};
}
function decision(m,now=Date.now()){
 const b=state(m,now);if(!b)return null;
 const due=b.state==='pending'&&now>=b.dueAt&&now<(b.expiresAt||0)&&now>=(b.nextAttemptAt||0);
 return {ok:true,enabled:['pending'].includes(b.state),shouldRun:due,batchId:b.batchId,reason:due?'batch_due':'batch_'+b.state+(b.state==='pending'?'_waiting':''),scrollDays:b.scrollDays,
  plan:{enabled:b.state!=='canceled',date:b.date,dueLabel:new Intl.DateTimeFormat('pt-BR',{timeZone:'America/Sao_Paulo',hour:'2-digit',minute:'2-digit'}).format(new Date(b.dueAt)),dueMin:new Date(b.dueAt-3*3600000).getUTCHours()*60+new Date(b.dueAt).getUTCMinutes(),scrollDays:b.scrollDays},batch:b};
}
function settle(m,batchId,{ok,count=0,outcome,error,now=Date.now()}){
 const b=m?.[FIELD];if(!b||b.batchId!==batchId||['completed','canceled'].includes(b.state))return m;
 b.attempts=(Number(b.attempts)||0)+1;b.lastAttemptAt=now;
 if(ok){b.state='completed';b.completedAt=now;b.count=count;b.outcome=outcome||'completed';b.lastError=null;}
 else{b.state=b.attempts>=3?'failed':'pending';b.lastError=String(error||outcome||'renew_failed').slice(0,240);b.nextAttemptAt=now+15*60000;}
 return m;
}
async function recordResult(nome,batchId,result,{store=require('./manifestStore')}={}){
 const saved=await store.update(nome,m=>settle(m,batchId,result));
 if(!saved?.[FIELD]||saved[FIELD].batchId!==batchId)throw Error('renew_batch_result_not_saved');
 return saved[FIELD];
}
function save(file,obj){fs.mkdirSync(path.dirname(file),{recursive:true});const tmp=file+'.'+process.pid+'.tmp';const fd=fs.openSync(tmp,'w');try{fs.writeFileSync(fd,JSON.stringify(obj));fs.fsyncSync(fd)}finally{fs.closeSync(fd)}fs.renameSync(tmp,file);}
async function startOnce(payload,{now=Date.now(),store=require('./manifestStore'),config=require('./serverConfig'),profiles=require('./fileStore').loadPerfisJson(),file=STATE}={}){
 if(payload?.action==='cancel')return cancelOnce(payload,{now,store,file});
 const cfg=normalize(payload,now);
 let old=null;try{old=JSON.parse(fs.readFileSync(file,'utf8'))}catch(e){if(e.code!=='ENOENT')throw e}
 if(old?.batchId===cfg.batchId&&old.canceledAt)throw Error('renew_batch_canceled');
 if(old?.batchId===cfg.batchId&&JSON.stringify(old.config)!==JSON.stringify(cfg))throw Error('renew_batch_id_payload_changed');
 if(old?.history?.includes(cfg.batchId))throw Error('renew_batch_already_finished');
 if(old&&old.batchId!==cfg.batchId&&old.config.endAt>now){
  for(const nome of old.profiles){const m=await store.read(nome).catch(()=>null);if(state(m,now)?.state==='pending')throw Error('renew_batch_already_active');}
 }
 const record=old?.batchId===cfg.batchId?old:{batchId:cfg.batchId,config:cfg,profiles:[...new Set(profiles.map(p=>p.nome).filter(Boolean))],history:[...(old?.history||[]),...(old?[old.batchId]:[])].slice(-64)};
 if(!record.profiles.length)throw Error('renew_batch_no_profiles');
 save(file,record);
 if(!record.recurringDisabled){
  const savedConfig=config.writeServerConfigAtomic({payload:{marketplaceRenew:{enabled:false}},updatedBy:'ct_renew_once'});
  if(savedConfig?.ok!==true)throw Error(savedConfig?.error||'renew_batch_disable_daily_failed');
  record.recurringDisabled=true;save(file,record);
 }
 const results=[];
 for(const nome of record.profiles){
  try{
   const saved=await store.update(nome,m=>{
    if(m[FIELD]?.batchId!==cfg.batchId)m[FIELD]=plan(nome,cfg);
    return m;
   });
   if(saved?.[FIELD]?.batchId!==cfg.batchId)throw Error('plan_not_saved');
   results.push({nome,state:state(saved,now).state,dueAt:saved[FIELD].dueAt,scrollDays:saved[FIELD].scrollDays});
  }catch(e){results.push({nome,state:'error',error:e.message});}
 }
 return {ok:results.every(r=>r.state!=='error'),batchId:cfg.batchId,recurringEnabled:false,total:results.length,scheduled:results.filter(r=>r.state==='pending').length,completed:results.filter(r=>r.state==='completed').length,failed:results.filter(r=>r.state==='error').length,results};
}
async function cancelOnce(payload,{now,store,file}){
 if(!/^[0-9a-f-]{36}$/i.test(payload.batchId||''))throw Error('renew_batch_id_invalid');
 const record=JSON.parse(fs.readFileSync(file,'utf8'));if(record.batchId!==payload.batchId)throw Error('renew_batch_cancel_mismatch');
 const results=[];
 for(const nome of record.profiles){try{
  const current=await store.read(nome);if(current?.[FIELD]?.batchId!==record.batchId||current[FIELD].state!=='pending'){results.push({nome,state:'unchanged'});continue;}
  const saved=await store.update(nome,m=>{if(m?.[FIELD]?.batchId===record.batchId&&m[FIELD].state==='pending')m[FIELD]={...m[FIELD],state:'canceled',canceledAt:now,cancelReason:'operator_canceled'};return m;});
  if(saved?.[FIELD]?.batchId!==record.batchId||saved[FIELD].state!=='canceled')throw Error('renew_batch_cancel_not_saved');
  results.push({nome,state:'canceled'});
 }catch(e){results.push({nome,state:'error',error:e.message});}}
 const failed=results.filter(r=>r.state==='error').length;
 if(!failed){record.canceledAt=record.canceledAt||now;save(file,record);}
 return {ok:failed===0,batchId:record.batchId,total:results.length,canceled:results.filter(r=>r.state==='canceled').length,failed,results};
}
function start(payload,options){const job=tail.catch(()=>{}).then(()=>startOnce(payload,options));tail=job.catch(()=>{});return job;}
function preview(payload,{now=Date.now(),profiles=require('./fileStore').loadPerfisJson()}={}){
 const cfg=normalize(payload,now),results=[...new Set(profiles.map(p=>p.nome).filter(Boolean))].map(nome=>{const p=plan(nome,cfg);return {nome,dueAt:p.dueAt,scrollDays:p.scrollDays}});
 return {ok:true,dryRun:true,batchId:cfg.batchId,total:results.length,results};
}
module.exports={FIELD,normalize,plan,state,decision,settle,recordResult,start,preview};
