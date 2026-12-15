'use strict';
// The caller owns retries. IPC timeouts cannot create additional copies of the
// same kind of work waiting behind the profile action lock.
function create({reason='account_reply_inflight'}={}){
 const pending=new Set();
 async function run(account,action){
  if(pending.has(account))return {ok:false,error:'delta_runtime_not_ready',reason};
  pending.add(account);
  try{return await action()}finally{pending.delete(account)}
 }
 run.pending=account=>pending.has(account);
 return run;
}
module.exports={create};
