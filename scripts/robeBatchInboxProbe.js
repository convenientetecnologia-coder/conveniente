'use strict';
const lease=require('./interactionLease'),budget=require('./interactionBudget');
// Observation only in the existing account Chrome/current 5G turn.
// No login, send, new process, chair acquisition or cookie copying.
async function probe({browser,account,deadlineAt=Date.now()+60000,clock=Date.now,
 createPage=(browser,account)=>require('./browser').newPageDaConta(browser,account,{source:'batch_inbox_observation',tries:1}),
 prepare=require('./virtusDelta').prepareProxyInbox,
 navigate=(page,timeout)=>page.goto('https://www.facebook.com/messages',{waitUntil:'domcontentloaded',timeout}),
 read=require('./virtusDirectScheduler').inboxPending,onEvent=()=>{}}) {
 let page,timer,finished=false,outcome;
 const emit=row=>{try{onEvent(row)}catch{}},started=clock(),until=Math.min(deadlineAt,started+60000);
 const unknown=reason=>({known:false,pending:true,reason});
 const check=()=>{
  if(finished||clock()>=until)throw Error('inbox_probe_timeout');
  lease.assert(page);
 };
 try {
  const work=(async()=>{
   const created=await createPage(browser,account);
   if(finished){await created.close();return unknown('inbox_probe_timeout');}
   page=created;budget.setPageDeadline(page,until);
   await require('./accountRateLimitGuard').install(page,account,{onEvent});
   check();await navigate(page,Math.max(1,until-clock()));check();
   const ready=await prepare(page);check();
   if(!ready?.ok)return unknown(ready?.reason||'inbox_unconfirmed');
   const result=await read(page);check();
   return {known:result.known===true,pending:result.pending!==false,reason:result.known?'inbox_observed':'inbox_unconfirmed'};
  })();
  outcome=await Promise.race([work,new Promise(resolve=>{
   timer=setTimeout(()=>resolve(unknown('inbox_probe_timeout')),Math.max(1,until-clock()));
  })]);
 } catch(error) {
  outcome=unknown(String(error.code||error.message||'inbox_probe_unconfirmed'));
 } finally {
  finished=true;clearTimeout(timer);
  if(page){
   budget.clearPageDeadline(page);
   if(!page.isClosed?.()){
    let closeTimer;
    try{
     await Promise.race([page.close(),new Promise((_,reject)=>{closeTimer=setTimeout(()=>reject(Error('inbox_probe_close_timeout')),5000)})]);
    }catch{
     // The rail will close the whole account process after this safe yield.
     outcome=unknown('inbox_probe_close_unconfirmed');
    }finally{clearTimeout(closeTimer);}
   }
  }
 }
 outcome=outcome||unknown('inbox_probe_unconfirmed');
 emit({step:'robe_batch_inbox_probe',...outcome,elapsedMs:clock()-started});
 return outcome;
}
module.exports={probe};
