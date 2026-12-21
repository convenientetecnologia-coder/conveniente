'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const host=require('./accountBrowserHost');
function browser(nome,pid){const b=new EventEmitter();let connected=true;b.process=()=>({pid});b.isConnected=()=>connected;b.close=async()=>{connected=false;b.emit('disconnected')};b._convenienteNome=nome;return b;}
test('handoff reserves the account, closes direct before proxy launch, and restores only after proxy exit',async()=>{
 const nome='handoff-sequence',a=browser(nome,1),b=browser(nome,2),events=[];host.register(nome,a);
 host.setWorkLifecycle(nome,{pause:async()=>events.push('pause'),launch:async()=>{assert.equal(a.isConnected(),false);events.push('proxy');host.register(nome,b);return b},resume:async()=>{assert.equal(b.isConnected(),false);events.push('resume')}});
 const transfer=await host.openWork(nome,a,{close:async x=>{events.push('close'+x.process().pid);await x.close()}});assert.equal(transfer.browser,b);assert(host.workPending(nome));
 await assert.rejects(host.openWork(nome,b),/account_work_in_progress/);await transfer.close();await transfer.close();assert.deepEqual(events,['pause','close1','proxy','close2','resume']);assert.equal(host.workPending(nome),false);
});
test('failure to confirm direct Chrome exit never launches a second browser; recovery holds the reservation until exit',async()=>{
 const nome='handoff-no-exit',a=browser(nome,3);host.register(nome,a);let launched=0,resumed=0;
 host.setWorkLifecycle(nome,{pause:async()=>{},launch:async()=>{launched++;},resume:async()=>{resumed++}});
 let retry,failed=true;await assert.rejects(host.openWork(nome,a,{close:async b=>{if(failed)throw Error('account_browser_exit_unconfirmed');await b.close()},scheduleRetry:fn=>{retry=fn}}),/exit_unconfirmed/);
 assert.equal(launched,0);assert.equal(host.workPending(nome),true);assert.equal(resumed,0);
 failed=false;retry();await new Promise(setImmediate);assert.equal(host.workPending(nome),false);assert.equal(resumed,1);
});
test('planned rest retains ownership through a transient close failure and retries without reopening',async()=>{
 const nome='rest-close-retry',b=browser(nome,4);let retry,failed=true,before=0;
 const closing=host.retire(nome,b,{before:async()=>before++,close:async b=>{if(failed)throw Error('fixture close timeout');await b.close()},scheduleRetry:fn=>{retry=fn}});
 await new Promise(setImmediate);assert(host.workPending(nome));assert.equal(before,1);
 failed=false;retry();await closing;assert.equal(before,1);assert.equal(host.workPending(nome),false);assert.equal(b.isConnected(),false);
});
test('the closed-5G rest deadline is persisted before the account reservation is released',async()=>{
 const nome='handoff-rest-persist',a=browser(nome,50),b=browser(nome,51);host.register(nome,a);let persisted=false;
 host.setWorkLifecycle(nome,{pause:async()=>{},launch:async()=>{host.register(nome,b);return b},afterClose:async({browser:closed})=>{assert.equal(closed,b);assert.equal(b.isConnected(),false);assert.equal(host.workPending(nome),true);persisted=true;},resume:async()=>{assert.equal(persisted,true);assert.equal(host.workPending(nome),false);}});
 const turn=await host.openWork(nome,a,{close:async b=>b.close()});await turn.close();assert.equal(persisted,true);
});
