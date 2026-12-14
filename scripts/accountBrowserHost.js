'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const browsers=new Map();
function profileDir(nome){
 if(!/^[a-z0-9_-]+$/i.test(String(nome||'')))throw Error('account_profile_name_invalid');
 const home=require('node:os').homedir();
 const root=process.platform==='win32'?path.join(process.env.LOCALAPPDATA||path.join(home,'AppData','Local'),'Google','Chrome','User Data'):path.join(home,'.config','google-chrome');
 return path.join(root,'Conveniente',nome);
}
function alive(pid){try{process.kill(pid,0);return true}catch(error){return error.code!=='ESRCH'}}
async function lock(dir,{isAlive=alive,recoverOrphan=async()=>{},ownerPid=process.pid,inspectProcess=require('./processOwnershipEvidence').inspect}={}){
 const directory=path.resolve(dir),file=path.join(directory,'.conveniente-browser-owner.json');
 fs.mkdirSync(directory,{recursive:true});
 const token=crypto.randomUUID();let record={version:1,token,ownerPid,chromePid:null,at:Date.now()};
 for(let attempt=0;attempt<3;attempt++){
  try{const fd=fs.openSync(file,'wx',0o600);try{fs.writeFileSync(fd,JSON.stringify(record));fs.fsyncSync(fd)}finally{fs.closeSync(fd)}break}
  catch(error){
   if(error.code!=='EEXIST')throw error;
   let old;try{old=JSON.parse(fs.readFileSync(file,'utf8'))}catch{throw Error('account_profile_lock_unconfirmed')}
   const notAfter=fs.statSync(file).mtimeMs;
   const stale=(pid,chrome=false)=>{
    const evidence=inspectProcess(pid,{notAfter,...(chrome?{expectedNames:['chrome.exe','chromium.exe','msedge.exe']}: {})});
    if(evidence.stale)try{require('./provisionAudit').append({ts:Date.now(),event:'account_profile_retired_pid',pid,role:chrome?'chrome':'worker',evidence})}catch{}
    return evidence.stale===true;
   };
   if(isAlive(old.ownerPid)&&!stale(old.ownerPid))throw Error('account_profile_in_use');
   if(old.chromePid&&isAlive(old.chromePid)&&!stale(old.chromePid,true)){
    await recoverOrphan(old.chromePid,directory);
    if(isAlive(old.chromePid)&&!stale(old.chromePid,true))throw Error('account_profile_chrome_exit_unconfirmed');
   }
   const current=JSON.parse(fs.readFileSync(file,'utf8'));if(current.token!==old.token)throw Error('account_profile_lock_changed');
   fs.unlinkSync(file);if(attempt===2)throw Error('account_profile_lock_contended');
  }
 }
 const owned=()=>{try{return JSON.parse(fs.readFileSync(file,'utf8')).token===token}catch{return false}};
 return {file,
  attach(browser){
   const child=browser.process?.();if(!child?.pid)throw Error('account_profile_chrome_pid_missing');
   if(!owned())throw Error('account_profile_lock_lost');record.chromePid=child.pid;
   fs.writeFileSync(file,JSON.stringify(record));child.once('exit',()=>this.release());
  },
  release(){if(record.chromePid&&isAlive(record.chromePid))return false;if(owned())fs.unlinkSync(file);return true}
 };
}
function register(nome,browser){
 const previous=browsers.get(nome);if(previous&&previous!==browser&&previous.isConnected?.())throw Error('account_browser_already_registered');
 browser._convenienteNome=nome;browsers.set(nome,browser);
 browser.once('disconnected',()=>{if(browsers.get(nome)===browser)browsers.delete(nome)});
 return browser;
}
function get(nome){const browser=browsers.get(nome);return browser?.isConnected?.()?browser:null}
function requireBrowser(nome,supplied){
 const browser=supplied||get(nome);
 if(!browser?.isConnected?.()||browser._convenienteNome!==nome)throw Error('account_browser_owner_unavailable');
 return browser;
}
module.exports={profileDir,lock,register,get,requireBrowser};
