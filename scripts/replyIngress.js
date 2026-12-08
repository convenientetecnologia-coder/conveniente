'use strict';
// The durable Edge queue owns waiting replies. IPC timeouts cannot create
// additional copies waiting behind the same profile action lock.
function create(){
 const pending=new Set();
 return async function run(account,action){
  if(pending.has(account))return {ok:false,error:'delta_runtime_not_ready',reason:'account_reply_inflight'};
  pending.add(account);
  try{return await action()}finally{pending.delete(account)}
 };
}
module.exports={create};
