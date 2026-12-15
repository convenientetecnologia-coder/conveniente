'use strict';
const fs=require('node:fs'),path=require('node:path');
const {Policy}=require('./virtusSchedulePolicy');
function create({root=path.join(__dirname,'../dados/perfis'),clock=Date.now,random=Math.random,saveState,readState,setTimer=setInterval,clearTimer=clearInterval,onEvent=()=>{}}={}){
 const policies=new Map(),sessions=new Map();
 const file=nome=>{if(!/^[a-z0-9_-]+$/i.test(nome))throw Error('direct_schedule_invalid_account');return path.join(root,nome,'virtus_schedule.json')};
 const policy=nome=>{if(!policies.has(nome)){let state={};try{state=readState?readState(nome):JSON.parse(fs.readFileSync(file(nome)))}catch(error){if(error.code!=='ENOENT'&&!readState)onEvent({nome,event:'direct_schedule_state_unreadable'});}policies.set(nome,new Policy({state,clock,random}));}return policies.get(nome)};
 const persist=nome=>{const state=policy(nome).snapshot();if(saveState)return saveState(nome,state);const dest=file(nome);fs.mkdirSync(path.dirname(dest),{recursive:true});const temp=dest+'.'+process.pid+'.tmp';fs.writeFileSync(temp,JSON.stringify(state),{mode:0o600});fs.renameSync(temp,dest);};
 function detach(nome,browser){const s=sessions.get(nome);if(s&&(!browser||s.browser===browser)){s.closed=true;clearTimer(s.timer);sessions.delete(nome);}}
 const api={snapshot:nome=>policy(nome).snapshot(),
  hotActive:nome=>policy(nome).hotActive(),
  deferWork(nome,until){policy(nome).deferWork(until);persist(nome);},
  mayOpen(nome,{initial=false}={}){const p=policy(nome);if(initial&&p.snapshot().phase==='new'){p.deferInitial();persist(nome);}return p.mayOpen();},
  resumeSoon(nome){const at=policy(nome).resumeSoon();persist(nome);return at;},
  incoming(nome,at,key){const changed=policy(nome).incoming(at,key);if(changed){persist(nome);const s=sessions.get(nome);if(s){s.revision++;s.settledAt=null;}onEvent({nome,event:'direct_virtus_incoming',hotUntil:policy(nome).snapshot().hotUntil});}return changed;},
  detach,
  attach({nome,browser,probe,isBusy=()=>false,close,navigate}){
   detach(nome);const p=policy(nome);p.opened();persist(nome);const s={browser,closed:false,busy:false,revision:0,settledAt:null,navDone:!navigate||random()>=.35};sessions.set(nome,s);
   browser.__ctVirtusDirectSession={incoming:(at,key)=>api.incoming(nome,at,key),snapshot:()=>p.snapshot(),stop:()=>detach(nome,browser)};
   browser.once('disconnected',()=>detach(nome,browser));
   let failures=0,nextCheck=0;
   const deferCheck=()=>{s.settledAt=null;nextCheck=clock()+Math.min(60000,15000*2**Math.min(2,failures++));};
   s.tick=async()=>{
    if(s.closed||s.busy||!browser.isConnected?.()||clock()<nextCheck)return;
    if(p.snapshot().phase==='hot'&&p.hotActive())return;
    s.busy=true;const revision=s.revision;
    try{
     if(await isBusy()||s.closed||revision!==s.revision)return;
     if(s.settledAt!==null&&clock()-s.settledAt<15000)return;
     const read=await probe();
     // The FIFO resolves the reader one microtask before its own finally
     // updates depth/running. Let it finish, then recheck real competing work.
     await Promise.resolve();
     if(s.closed||revision!==s.revision||await isBusy())return;
     if(read?.ready!==true){deferCheck();onEvent({nome,event:'direct_virtus_inbox_unconfirmed',reason:read?.reason||'not_ready'});return;}
     failures=0;
     if(read.pending){s.settledAt=null;nextCheck=clock()+15000;p.checked({ready:true,pending:true});persist(nome);return;}
     if(s.settledAt===null){s.settledAt=clock();return;}
     if(clock()-s.settledAt<15000)return;
     if(!s.navDone){s.navDone=true;await navigate();s.settledAt=null;return;}
     if(s.closed||revision!==s.revision||await isBusy())return;
     const before=p.snapshot(),decision=p.checked({ready:true,pending:false});
     if(decision.close){
      try{await close(decision);detach(nome,browser);persist(nome);onEvent({nome,event:'direct_virtus_rest',...decision,emptyStreak:p.snapshot().emptyStreak});}
      catch(error){if(revision===s.revision&&p.snapshot().lastInboundAt<=before.lastInboundAt)p.state=before;onEvent({nome,event:'direct_virtus_close_unconfirmed',error:String(error.message||error)});throw error;}
     }
    }catch(error){deferCheck();onEvent({nome,event:'direct_virtus_check_failed',error:String(error.message||error)});}
    finally{s.busy=false;}
   };
   s.timer=setTimer(()=>s.tick().catch(()=>{}),5000);s.timer.unref?.();return {tick:s.tick,stop:()=>detach(nome,browser),snapshot:()=>p.snapshot()};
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
