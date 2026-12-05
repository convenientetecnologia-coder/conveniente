'use strict';

// Observe the submitted login until it is authenticated or explicitly rejected.
// This observer never submits credentials, reloads a page or acquires a new chair.
async function wait({page,inspect,timeoutMs=180000,stableMs=2000,clock=Date.now,sleep=ms=>new Promise(r=>setTimeout(r,ms))}){
 const budget=require('./interactionBudget').timeout(page,timeoutMs,clock());
 const until=clock()+budget;let readySince=null;
 while(clock()<until){
  await require('./interactionLease').wait(page,{timeoutMs:Math.max(0,until-clock()),clock,sleep});
  try{
   const state=await inspect({remainingMs:Math.max(0,until-clock())});
   require('./interactionLease').assert(page);
   if(state?.error)return {ok:false,error:state.error};
   if(state?.authenticated){
    if(readySince===null)readySince=clock();
    if(clock()-readySince>=stableMs&&clock()<until)return {ok:true};
   }else readySince=null;
  }catch(error){
   if(!/execution context was destroyed|cannot find.*context|context.*destroyed|inspected target navigated/i.test(String(error.message||error)))throw error;
   readySince=null;
  }
  await sleep(Math.min(500,Math.max(0,until-clock())));
 }
 return {ok:false,error:'login_result_unconfirmed'};
}
module.exports={wait};
