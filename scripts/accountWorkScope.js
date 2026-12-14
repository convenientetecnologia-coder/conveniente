'use strict';
// Open a bounded lifetime inside the account's serialized network turn. No
// second browser or second persistent context is created for this work.
async function open(run){
 let entered=false,resolveReady,rejectReady,finish;
 const ready=new Promise((resolve,reject)=>{resolveReady=resolve;rejectReady=reject});
 const done=new Promise(resolve=>{finish=resolve});
 const task=Promise.resolve().then(()=>run(async lease=>{entered=true;resolveReady(lease);await done;return {ok:true}}));
 task.then(()=>{if(!entered)rejectReady(Error('account_work_not_entered'))},rejectReady);
 const lease=await ready;
 let closing;
 return {lease,close(){if(!closing){finish();closing=task}return closing},get entered(){return entered}};
}
module.exports={open};
