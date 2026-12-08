'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFile}=require('node:child_process');
function releaseOwnedRestartHold(requestId,{root=path.resolve(__dirname,'..'),clock=Date.now,bootIntent=require('./bootIntent'),cellLifecycle=require('./cellLifecycle'),legacyHoldAt=0}={}){
 if(!/^[a-f0-9-]{36}$/i.test(requestId||''))throw Error('invalid_restart_request');
 const job=JSON.parse(fs.readFileSync(path.join(root,'dados/restart_full_pending.json'),'utf8'));
 if(job.requestId!==requestId||job.deadlineAt<clock())throw Error('restart_request_mismatch');
 const hold=bootIntent.readHumanHold();
 const owned=hold.by==='full_restart:'+requestId;
 const legacy=Number.isSafeInteger(legacyHoldAt)&&legacyHoldAt>0&&hold.by==='api_cells_stop'&&hold.at===legacyHoldAt;
 if(hold.active!==true||hold.reason!=='stop_workers'||(!owned&&!legacy)||hold.at<job.requestedAt)throw Error('restart_hold_owner_mismatch');
 bootIntent.clearHumanHold({by:'full_restart:'+requestId});cellLifecycle.setCellsStopped(false);
 return {ok:true,requestId};
}
function create({root=path.resolve(__dirname,'..'),pid=process.pid,platform=process.platform,clock=Date.now,execute=(exe,args)=>new Promise((resolve,reject)=>execFile(exe,args,{windowsHide:true,timeout:20000,maxBuffer:16384},(error,stdout)=>error?reject(error):resolve(stdout)))}={}){
 const pending=path.join(root,'dados/restart_full_pending.json');
 return {async schedule({confirm}={}){
  if(confirm!==true)return {ok:false,error:'full_restart_confirmation_required'};
  if(platform!=='win32')return {ok:false,error:'full_restart_requires_windows'};
  fs.mkdirSync(path.dirname(pending),{recursive:true});
  const job={requestId:crypto.randomUUID(),indexPid:pid,requestedAt:clock(),deadlineAt:clock()+20*60000};
  try{
   const desiredFile=path.join(root,'dados/desired.json');
   const desired=fs.existsSync(desiredFile)?JSON.parse(fs.readFileSync(desiredFile,'utf8')):{};
   job.reopenAfterRestart=!(desired._autoOpen?.enabled===false&&desired._autoOpen?.changedBy==='daily_window_scheduler');
   let fd;
   try{fd=fs.openSync(pending,'wx')}catch(error){
    if(error.code!=='EEXIST')throw error;
    const old=JSON.parse(fs.readFileSync(pending,'utf8'));
    if(old.deadlineAt>=clock())return {ok:false,error:'full_restart_pending',requestId:old.requestId};
    fs.unlinkSync(pending);fd=fs.openSync(pending,'wx');
   }
   try{fs.writeFileSync(fd,JSON.stringify(job))}finally{fs.closeSync(fd)}
   const exe=path.join(process.env.SystemRoot||'C:/Windows','System32/WindowsPowerShell/v1.0/powershell.exe');
   const args=['-NoProfile','-NonInteractive','-WindowStyle','Hidden','-ExecutionPolicy','Bypass','-File',path.join(root,'scripts/fullRestart.ps1'),'-Mode','Launch','-RequestId',job.requestId,'-IndexPid',String(pid),'-Port',String(Number(process.env.PORT)||8088)];
   const result=JSON.parse(String(await execute(exe,args)).trim().replace(/^\uFEFF/,''));
   if(result.ok!==true||!Number.isInteger(result.helperPid)||result.helperPid<1)throw Error(result.error||'full_restart_launch_unconfirmed');
   return {ok:true,accepted:true,status:'restart_scheduled',requestId:job.requestId,oldIndexPid:pid,helperPid:result.helperPid};
  }catch(error){
   try{if(JSON.parse(fs.readFileSync(pending,'utf8')).requestId===job.requestId)fs.unlinkSync(pending)}catch{}
   return {ok:false,error:'full_restart_launch_failed',detail:String(error.message||error).slice(0,240)};
  }
 }};
}
module.exports={create,releaseOwnedRestartHold};
if(require.main===module){try{if(process.argv[2]!=='release-owned-hold')throw Error('unknown_restart_action');process.stdout.write(JSON.stringify(releaseOwnedRestartHold(process.argv[3],{legacyHoldAt:Number(process.argv[4])||0})))}catch(error){process.stderr.write(String(error.message||error));process.exitCode=1}}
