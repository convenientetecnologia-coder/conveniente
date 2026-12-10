'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {supervisorOpenFailure}=require('./supervisorOpenFailure');
const retry=require('./stockProvisionRetry'),state=require('./accountProvisioningState');

test('opening refusal preserves IPC and anti-flap errors rather than unknown',()=>{
 for(const reason of ['timeout','ipc_send_failed','supervisor_unreachable','kill_guard_until']){
  const r=supervisorOpenFailure({ok:false,error:reason});
  assert.equal(r.reason,reason);assert.equal(r.error,'supervisor_denied:'+reason);
 }
 assert.equal(supervisorOpenFailure({ok:false,reason:'slots',error:'ignored'}).reason,'slots');
 assert.equal(supervisorOpenFailure(null).reason,'unknown');
});

test('repeated opening refusals defer without exhausting cadastro or claiming rejected credentials',async()=>{
 for(const response of [{error:'timeout'},{error:'kill_guard_until'},{error:'ipc_send_failed'},{reason:'maintenance_provision'},null]){
  const {error}=supervisorOpenFailure(response),d={perfis:{a:{provisioningPending:true,provisioningAttempts:4}}};
  assert.equal(retry.isTransient(error),true);assert.equal(state.restriction(error),null);
  for(let i=0;i<8;i++)await state.settle([{profileName:'a',ok:false,error}],{update:async f=>f(d),now:()=>1000});
  assert.equal(d.perfis.a.provisioningPending,true);assert.equal(d.perfis.a.provisioningAttempts,4);
  assert.equal(d.perfis.a.provisioningResult,undefined);assert.equal(d.perfis.a.provisioningDeferrals,8);
  assert.equal(d.perfis.a.provisioningNextAt,response?.reason==='maintenance_provision'?31000:301000);
 }
 for(const e of ['configure_blocked_url_checkpoint','password_rejected','credentials_rejected'])assert.equal(retry.isTransient(e),false);
});
