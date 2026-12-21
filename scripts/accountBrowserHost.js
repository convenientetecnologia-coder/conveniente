'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const browsers=new Map();
const lifecycles=new Map(),work=new Map();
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
 const token=crypto.randomUUID();let record={version:1,token,ownerPid,chromePid:null,at:Date.now()},chromeExited=false;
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
    await recoverOrphan(old.chromePid,directory,{file,token:old.token,notAfter,notBefore:old.at});
    if(isAlive(old.chromePid)&&!stale(old.chromePid,true))throw Error('account_profile_chrome_exit_unconfirmed');
   }
   const current=JSON.parse(fs.readFileSync(file,'utf8'));if(current.token!==old.token)throw Error('account_profile_lock_changed');
   fs.unlinkSync(file);if(attempt===2)throw Error('account_profile_lock_contended');
  }
 }
 let attachedChild,currentBrowser;
 const owned=()=>{try{return JSON.parse(fs.readFileSync(file,'utf8')).token===token}catch{return false}};
 return {file,
  attach(browser){
   const child=browser.process?.();if(!child?.pid)throw Error('account_profile_chrome_pid_missing');
   if(!owned()||attachedChild)throw Error('account_profile_lock_lost');record.chromePid=child.pid;
   attachedChild=child;currentBrowser=browser;
   child.once('exit',()=>{chromeExited=true;try{this.release()}catch{}});
   fs.writeFileSync(file,JSON.stringify(record));
   if(child.exitCode!=null||child.signalCode){chromeExited=true;this.release();throw Error('account_browser_exited_during_launch');}
  },
  childFor(browser){return browser===currentBrowser?attachedChild:null;},
  rebind(previous,next){
   if(!previous||previous!==currentBrowser||chromeExited||!owned()||attachedChild.killed||
      previous.isConnected?.()||!next.isConnected?.()||!previous.wsEndpoint?.()||
      previous.wsEndpoint()!==next.wsEndpoint?.()||previous.__ctPlannedLifecycleClose||
      (next.process?.()&&next.process()!==attachedChild))throw Error('account_reconnect_unconfirmed');
   currentBrowser=next;
   next.__ctProfileOwnership=this;
  },
  forceExit(child){
   if(!child || child!==attachedChild || chromeExited || child.exitCode!=null || child.signalCode || child.killed)return false;
   const row=JSON.parse(fs.readFileSync(file,'utf8'));
   if(row.token!==token || row.ownerPid!==process.pid || row.chromePid!==record.chromePid || row.chromePid!==child.pid)return false;
   const paths=(child.spawnargs||[]).filter(arg=>arg.startsWith('--user-data-dir='));
   if(paths.length!==1 || path.relative(directory,paths[0].slice('--user-data-dir='.length).replace(/^"|"$/g,''))!=='')return false;
   // Native ChildProcess handle only. Never signal an unverified numeric PID.
   return child.kill('SIGKILL');
  },
  release(){if(record.chromePid&&!chromeExited&&isAlive(record.chromePid))return false;if(owned())fs.unlinkSync(file);return true}
 };
}
function register(nome,browser){
 const previous=browsers.get(nome);if(previous&&previous!==browser&&previous.isConnected?.())throw Error('account_browser_already_registered');
 browser._convenienteNome=nome;browsers.set(nome,browser);
 browser.once('disconnected',()=>{
  if(browsers.get(nome)===browser)browsers.delete(nome);
  if(!browser.__ctProfileOwnership||browser.__ctPlannedLifecycleClose)return;
  const timer=setTimeout(()=>{
   try{retireDisconnected(nome,browser);}catch{
    try{require('./provisionAudit').append({ts:Date.now(),event:'disconnected_browser_owner_unconfirmed',nome})}catch{}
   }
  },GRACE_MS);
  timer.unref?.();
 });
 return browser;
}
function reconnect(nome,previous,next){
 const owner=previous?.__ctProfileOwnership;
 if(!owner||previous._convenienteNome!==nome||get(nome)||workPending(nome))throw Error('account_reconnect_unconfirmed');
 owner.rebind(previous,next);
 next.__ctNetworkPurpose=previous.__ctNetworkPurpose;
 return register(nome,next);
}
function retireDisconnected(nome,browser){
 const owner=browser.__ctProfileOwnership,child=owner?.childFor(browser);
 if(!child||child.exitCode!=null||child.signalCode||child.killed||browser.isConnected?.()||get(nome)||
    browser._convenienteNome!==nome||browser.__ctPlannedLifecycleClose)return false;
 if(!owner.forceExit(child))throw Error('account_browser_owner_unconfirmed');
 try{require('./provisionAudit').append({ts:Date.now(),event:'disconnected_browser_termination_requested',nome,pid:child.pid})}catch{}
 return true;
}
function get(nome){const browser=browsers.get(nome);return browser?.isConnected?.()?browser:null}
function requireBrowser(nome,supplied){
 const browser=supplied||get(nome);
 if(!browser?.isConnected?.()||browser._convenienteNome!==nome)throw Error('account_browser_owner_unavailable');
 return browser;
}
function setWorkLifecycle(nome,lifecycle){lifecycles.set(nome,lifecycle);}
function workPending(nome){return work.has(nome);}
const GRACE_MS=25000, WATCHDOG_MS=60000;
function retryLater(fn) {
  const t=setTimeout(fn,3000);
  t.unref?.();
  return t;
}

// One deadline per transfer, including retries. A business task may run
// longer than the transfer budget and gets a new deadline on return.
function reserve(nome,purpose,timeoutMs,onExpire) {
  if(work.has(nome))throw Error('account_work_in_progress');
  const token={purpose};
  work.set(nome,token);
  let timer,deadline,expired,controller;
  const active=()=>work.get(nome)===token;
  const disarm=()=>{clearTimeout(timer);timer=null;};
  function release(){
    disarm();
    if(!active())return false;
    work.delete(nome);
    return true;
  }
  function arm(){
    if(timer||!active())return;
    controller=new AbortController();
    deadline=Date.now()+timeoutMs;
    expired=new Promise((_,reject)=>{
      timer=setTimeout(()=>{
        if(!release())return;
        const error=Error('account_handoff_watchdog');
        controller.abort(error);
        reject(error);
        try{onExpire(error);}catch{}
      },timeoutMs);
    });
    expired.catch(()=>{});
  }
  arm();
  return {active,release,arm,disarm,
    async step(action){
      if(!active())throw Error('account_handoff_watchdog');
      const opts={signal:controller.signal,timeoutMs:Math.max(1,deadline-Date.now())};
      return Promise.race([expired,action(opts)]);
    }
  };
}

async function retire(nome,browser,{before=async()=>{},close=closeAndWait,onRetry=()=>{},scheduleRetry=retryLater,watchdogMs=WATCHDOG_MS}={}){
  const gate=reserve(nome,'rest_close',watchdogMs,onRetry);
  try{
    await gate.step(before);
    browser.__ctPlannedLifecycleClose='virtus_rest';
    while(gate.active()){
      try{await gate.step(opts=>close(browser,opts));return;}
      catch(error){
        if(!gate.active())throw error;
        try{onRetry(error);}catch{}
        await gate.step(()=>new Promise(resolve=>scheduleRetry(resolve)));
      }
    }
  }finally{gate.release();}
}

const shutdowns=new WeakMap();
function closeAndWait(browser,options){
  const pending=shutdowns.get(browser);
  if(pending)return pending;
  const job=waitForExit(browser,options).finally(()=>shutdowns.delete(browser));
  shutdowns.set(browser,job);
  return job;
}
async function waitForExit(browser,{
  timeoutMs=WATCHDOG_MS, graceMs=GRACE_MS, signal, isAlive=alive,
  clock=Date.now, sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))
}={}){
  const started=clock(),owner=browser.__ctProfileOwnership;
  const child=browser.process?.()||owner?.childFor?.(browser),pid=child?.pid;
  if(owner?.childFor&&(!child?.pid||owner.childFor(browser)!==child))throw Error('account_browser_owner_unconfirmed');
  let forced=false;
  const exited=()=>pid ? child.exitCode!=null || !!child.signalCode || !isAlive(pid) : !browser.isConnected?.();
  signal?.throwIfAborted();
  // close() itself may never settle. Process exit and the profile lock are
  // the evidence, not resolution of the DevTools request.
  Promise.resolve().then(()=>browser.close()).catch(()=>{});
  for(;;){
    signal?.throwIfAborted();
    const elapsed=clock()-started;
    if(exited()){
      if(owner)owner.release();
      if(!browser.isConnected?.()&&(!owner||!fs.existsSync(owner.file)))return;
    }else if(!forced&&elapsed>=graceMs&&elapsed<timeoutMs){
      forced=true;
      if(!owner?.forceExit?.(child))throw Error('account_browser_owner_unconfirmed');
      continue;
    }
    if(elapsed>=timeoutMs)throw Error('account_browser_exit_unconfirmed');
    await sleep(Math.min(100,timeoutMs-elapsed));
  }
}

async function openWork(nome,supplied,{
  close=closeAndWait,purpose='publish',scheduleRetry=retryLater,watchdogMs=WATCHDOG_MS
}={}){
  if(work.has(nome))throw Error('account_work_in_progress');
  const lifecycle=lifecycles.get(nome);
  if(!lifecycle)throw Error('account_hybrid_lifecycle_unavailable');
  const original=requireBrowser(nome,supplied);
  let browser,closing,sourceClosed=false,paused=false,pausing=false,unlock;
  const gate=reserve(nome,purpose,watchdogMs,error=>{
    if(!paused)unlock?.();
    try{lifecycle.onCloseFailure?.(error);}catch{}
    if(pausing||paused||original.__ctPlannedLifecycleClose)Promise.resolve(lifecycle.resume({original,browser,error})).catch(()=>{});
  });
  const finish=()=>{
    if(closing)return closing;
    if(!gate.active())return Promise.resolve();
    gate.arm();
    closing=(async()=>{
      if(paused&&!sourceClosed){
        await gate.step(opts=>close(original,opts));
        sourceClosed=true;
      }
      const current=browser||(get(nome)!==original?get(nome):null);
      if(current)await gate.step(opts=>close(current,opts));
      // Persist the direct-network deadline before releasing this account lock.
      if(current&&lifecycle.afterClose)await gate.step(()=>lifecycle.afterClose({browser:current,purpose}));
      return current;
    })().catch(error=>{
      closing=null;
      if(gate.active()){
        try{lifecycle.onCloseFailure?.(error);}catch{}
        scheduleRetry(()=>finish().catch(()=>{}));
      }
      throw error;
    }).then(async current=>{
      if(gate.release())await lifecycle.resume({original,browser:current});
    });
    return closing;
  };
  try{
    if(lifecycle.drain)unlock=await gate.step(async({signal})=>{
      const release=await lifecycle.drain({browser:original,purpose,signal});
      if(signal.aborted)release?.();
      return release;
    });
    pausing=true;
    await gate.step(({signal})=>lifecycle.pause({browser:original,purpose,signal}));
    paused=true;
    pausing=false;
    original.__ctPlannedLifecycleClose='hybrid_handoff';
    await gate.step(opts=>close(original,opts));
    sourceClosed=true;
    browser=await gate.step(async({signal})=>{
      const result=await lifecycle.launch({purpose,signal});
      if(signal.aborted){await close(result);throw signal.reason;}
      return result;
    });
    requireBrowser(nome,browser);
    browser.__ctPlannedLifecycleClose='hybrid_work';
    gate.disarm();
    return {browser,close:finish};
  }catch(error){
    if(gate.active()){
      if(!paused){unlock?.();gate.release();}
      else try{await finish();}catch{}
    }
    throw error;
  }
}
module.exports={profileDir,lock,register,reconnect,retireDisconnected,get,requireBrowser,setWorkLifecycle,workPending,closeAndWait,openWork,retire};
