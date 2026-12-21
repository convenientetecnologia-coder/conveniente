'use strict';
const fs=require('node:fs'),path=require('node:path');
const {Policy}=require('./virtusSchedulePolicy');
function create({root=path.join(__dirname,'../dados/perfis'),clock=Date.now,random=Math.random,saveState,readState,sessionConfig=()=>({}),setTimer=setInterval,clearTimer=clearInterval,onEvent=()=>{}}={}){
 const policies=new Map(),sessions=new Map();
 const file=nome=>{if(!/^[a-z0-9_-]+$/i.test(nome))throw Error('direct_schedule_invalid_account');return path.join(root,nome,'virtus_schedule.json')};
 const policy=nome=>{if(!policies.has(nome)){let state={};try{state=readState?readState(nome):JSON.parse(fs.readFileSync(file(nome)))}catch(error){if(error.code!=='ENOENT'&&!readState)onEvent({nome,event:'direct_schedule_state_unreadable'});}policies.set(nome,new Policy({state,clock,random,sessionConfig:()=>sessionConfig(nome)}));}return policies.get(nome)};
 const persist=nome=>{
  const p=policy(nome),state=p.serialize();
  if(saveState)saveState(nome,state);
  else{
   const dest=file(nome);fs.mkdirSync(path.dirname(dest),{recursive:true});
   const temp=dest+'.'+process.pid+'.tmp';fs.writeFileSync(temp,JSON.stringify(state),{mode:0o600});fs.renameSync(temp,dest);
  }
  p.historyDirty=false;
 };
 function snapshot(nome){
  const p=policy(nome),state=p.snapshot();
  if(p.historyDirty&&clock()>=(p.retryPersistAt||0)){
   try{persist(nome);}catch{p.retryPersistAt=clock()+60000;onEvent({nome,event:'direct_schedule_save_failed'});}
  }
  return state;
 }
 function detach(nome,browser){const s=sessions.get(nome);if(s&&(!browser||s.browser===browser)){policy(nome).rhythm.live=false;s.closed=true;clearTimer(s.timer);if(s.onDisconnect)s.browser.off?.('disconnected',s.onDisconnect);if(s.browser.__ctVirtusDirectSession===s.handle)delete s.browser.__ctVirtusDirectSession;sessions.delete(nome);}}
 function register({nome,browser}){
  const old=sessions.get(nome);if(old&&!old.closed&&old.browser===browser)return old;
  detach(nome);const s={browser,closed:false,busy:false,revision:0,settledAt:null,recoverAfter:0,recovered:false,verified:false,timer:null};sessions.set(nome,s);
  s.handle={incoming:(at,key,messageId)=>api.incoming(nome,at,key,messageId),interaction:at=>api.interaction(nome,at),snapshot:()=>snapshot(nome),stop:()=>detach(nome,browser)};
  browser.__ctVirtusDirectSession=s.handle;s.onDisconnect=()=>detach(nome,browser);browser.once('disconnected',s.onDisconnect);return s;
 }
 const api={snapshot,
  hotActive:nome=>policy(nome).hotActive(),
  interaction(nome,at=clock()){const changed=policy(nome).interaction(at);if(changed)persist(nome);return changed;},
  deferWork(nome,until){policy(nome).deferWork(until);persist(nome);},
  mayOpen(nome,{initial=false}={}){const p=policy(nome);if(snapshot(nome).phase==='new'&&initial){p.deferInitial();persist(nome);}return p.mayOpen();},
  resumeSoon(nome){const at=policy(nome).resumeSoon();persist(nome);return at;},
  incoming(nome,at,key,messageId){
   const p=policy(nome),changed=p.incoming(at,key,messageId);
   if(changed){const s=sessions.get(nome);if(s){s.revision++;s.settledAt=null;s.browser.__ctVirtusNavigation?.cancel?.('virtus_navigation_inbound');}}
   const state=snapshot(nome);
   if(changed)onEvent({nome,event:'direct_virtus_incoming',hotUntil:state.hotUntil,inboundCount24h:state.inboundCount24h});
   return changed;
  },
  detach,register,
  attach({nome,browser,probe,isBusy=()=>false,hasPending=()=>false,close,navigate,routeLost=()=>false,postingSchedule=()=>({})}){
   detach(nome);const p=policy(nome);browser.__ctDirectSessionStartedAt=browser.__ctDirectSessionStartedAt||clock();p.opened(browser.__ctDirectSessionStartedAt);persist(nome);const s=register({nome,browser});
   let failures=0,nextCheck=0,routeFailures=0;
   const deferCheck=()=>{s.settledAt=null;nextCheck=clock()+Math.min(60000,15000*2**Math.min(2,failures++));};
   s.tick=async()=>{
    if(s.closed||s.busy||!browser.isConnected?.()||clock()<nextCheck)return;
    if(hasPending()){browser.__ctVirtusNavigation?.cancel?.('virtus_navigation_reply_pending');s.settledAt=null;return;}
    if(browser.__ctVirtusNavigation?.active){s.settledAt=null;return;}
    if(p.snapshot().phase==='hot'&&p.hotActive()&&(!routeLost()||clock()<s.recoverAfter))return;
    s.busy=true;const revision=s.revision;
    try{
     if(await isBusy()||hasPending()||browser.__ctVirtusNavigation?.active||s.closed||revision!==s.revision){s.settledAt=null;return;}
     if(s.settledAt!==null&&clock()-s.settledAt<15000)return;
     const read=await probe();
     // The FIFO resolves the reader one microtask before its own finally
     // updates depth/running. Let it finish, then recheck real competing work.
     await Promise.resolve();
     if(await isBusy()||hasPending()||browser.__ctVirtusNavigation?.active||s.closed||revision!==s.revision){s.settledAt=null;return;}
     if(read?.needsRoute===true&&navigate&&clock()>=s.recoverAfter){
      // A route recovery belongs to this session only. Never keep the old
      // idle observation across a document change, even if recovery fails.
      s.settledAt=null;
      // A redirect alone cannot reset the budget. Keep checking the inbox,
      // but space repeat navigations until a fresh list has been verified.
      const retryMs=Math.min(900000,120000*2**Math.min(3,routeFailures++));
      s.recoverAfter=clock()+retryMs;
      const current=()=>!s.closed&&s.revision===revision&&sessions.get(nome)===s&&browser.isConnected?.()===true;
      const result=await navigate(current);
      if(!current())return;
      if(result?.ok!==true)deferCheck();
      else{s.recovered=true;s.verified=false;failures=0;}
      onEvent({nome,event:'direct_virtus_route_return',ok:result?.ok===true,retryMs});
      return;
     }
     if(read?.ready!==true||typeof read.pending!=="boolean"){deferCheck();onEvent({nome,event:'direct_virtus_inbox_unconfirmed',reason:read?.reason||'not_ready'});return;}
     failures=0;routeFailures=0;s.recoverAfter=0;
     if(!s.verified){s.verified=true;onEvent({nome,event:'direct_virtus_route_checked',routeRecovered:s.recovered,pending:read.pending});}
     if(read.pending){if(!s.pending)p.interaction(clock());s.pending=true;s.settledAt=null;nextCheck=clock()+15000;p.checked({ready:true,pending:true});persist(nome);return;}
     s.pending=false;
     if(s.settledAt===null){s.settledAt=clock();return;}
     if(clock()-s.settledAt<15000)return;
     if(await isBusy()||hasPending()||s.closed||revision!==s.revision){s.settledAt=null;return;}
     const posting=await postingSchedule();
     if(await isBusy()||hasPending()||s.closed||revision!==s.revision){s.settledAt=null;return;}
     const before=p.snapshot(),decision=p.checked({ready:true,pending:false,...posting});
     if(decision.close){
      try{await close(decision);p.closed(decision);detach(nome,browser);persist(nome);onEvent({nome,event:'direct_virtus_rest',routeRecovered:s.recovered,...decision,nextOpenAt:p.snapshot().nextOpenAt,emptyStreak:p.snapshot().emptyStreak});}
      catch(error){if(revision===s.revision&&p.snapshot().lastInboundAt<=before.lastInboundAt){p.state=before;p.rhythm.state=p.state;}onEvent({nome,event:'direct_virtus_close_unconfirmed',error:String(error.message||error)});throw error;}
     }
    }catch(error){deferCheck();onEvent({nome,event:'direct_virtus_check_failed',error:String(error.message||error)});}
    finally{s.busy=false;}
   };
   s.timer=setTimer(()=>s.tick().catch(()=>{}),40000);s.timer.unref?.();return {tick:s.tick,stop:()=>detach(nome,browser),snapshot:()=>p.snapshot()};
  }
 };return api;
}
async function inboxPending(page){
 return page.evaluate(()=>{
  const visible=e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>2&&r.height>2&&s.display!=='none'&&s.visibility!=='hidden'};
  const grid=[...document.querySelectorAll('[role="grid"][aria-label]')].find(e=>e.getAttribute('aria-label')?.trim().toLowerCase()==='marketplace'&&visible(e));
  if(!grid)return {known:false,pending:true};
  const unread=[...grid.querySelectorAll('[aria-label],[data-testid]')].some(e=>visible(e)&&/(?:n[aã]o lid[ao]s?|unread|nova mensagem|new message)/i.test((e.getAttribute('aria-label')||'')+' '+(e.getAttribute('data-testid')||'')));
  return {known:true,pending:unread};
 });
}
module.exports={create,inboxPending};
