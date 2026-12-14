'use strict';
const path=require('node:path'),cp=require('node:child_process');
function windowsProcess(pid){
 if(!Number.isInteger(pid)||pid<=0)throw Error('invalid_process_id');
 const script="$ErrorActionPreference='Stop'; $p=Get-CimInstance Win32_Process -Filter 'ProcessId = "+pid+"'; if($null -eq $p){'null'}else{ @{name=$p.Name; createdAt=([DateTimeOffset]$p.CreationDate).ToUnixTimeMilliseconds()} | ConvertTo-Json -Compress }";
 return JSON.parse(cp.execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{windowsHide:true,encoding:'utf8',timeout:8000,maxBuffer:4096}).trim());
}
// A numeric PID may have been reused after a worker/Index restart. Only
// OS evidence of absence, a different executable or a newer birth retires it.
// Access denied and inconclusive reads retain the lock.
function inspect(pid,{notAfter,expectedNames=[path.basename(process.execPath)],query=windowsProcess,platform=process.platform}={}){
 if(platform!=='win32')return {stale:false,reason:'process_identity_unavailable'};
 try{
  const p=query(pid);if(p===null)return {stale:true,reason:'process_absent'};
  if(!p||typeof p.name!=='string'||!p.name)return {stale:false,reason:'process_identity_unconfirmed'};
  if(!expectedNames.some(n=>String(n).toLowerCase()===p.name.toLowerCase()))return {stale:true,reason:'pid_executable_reused',name:p.name};
  if(Number.isFinite(notAfter)&&Number.isFinite(p.createdAt)&&p.createdAt>notAfter+1000)return {stale:true,reason:'pid_birth_reused',name:p.name,createdAt:p.createdAt};
  return {stale:false,reason:'owner_still_possible',name:p.name};
 }catch{return {stale:false,reason:'process_identity_unconfirmed'}}
}
module.exports={inspect};
