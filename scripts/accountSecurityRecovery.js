'use strict';
// A security intro is a normal UI step, not a credential attempt. Run it off
// the nurse loop so a slow checkpoint never delays the other accounts.
const pending=new WeakMap();
function isReason(reason){return ['account_security_entry','account_security_unresolved','security_step_unconfirmed'].includes(String(reason||''));}
function start({page,nome,canAct,onResult=async()=>{},onEvent=()=>{},check=require('./accountSecurityGate').check}){
 if(pending.has(page))return {started:false,task:pending.get(page)};
 if(!canAct())return {started:false};
 const assertHealthy=()=>{
  if(!canAct()){const error=Error('account_security_recovery_cancelled');error.code='account_security_recovery_cancelled';throw error;}
  require('./interactionLease').assert(page);
 };
 const emit=data=>{try{onEvent(data)}catch{}};
 const began=Date.now();
 const task=Promise.resolve().then(async()=>{
  assertHealthy();emit({event:'account_security_recovery_start'});
  const result=await check({page,nome,assertHealthy,timeoutMs:30000});
  assertHealthy();await onResult(result);
  emit({event:'account_security_recovery_done',state:result.state,reason:result.reason,elapsedMs:Date.now()-began});
  return result;
 }).catch(error=>{
  const cancelled=error.code==='account_security_recovery_cancelled';
  emit({event:'account_security_recovery_error',cancelled,error:String(error.message||error).slice(0,180),elapsedMs:Date.now()-began});
  return {ok:false,cancelled,error:String(error.message||error)};
 }).finally(()=>pending.delete(page));
 pending.set(page,task);return {started:true,task};
}
module.exports={isReason,start};
