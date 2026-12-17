'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{retryPlan,isTransient}=require('./stockProvisionRetry');
test('falhas técnicas observadas em produção não encerram cadastro como falha definitiva',()=>{
 for(const error of ['maintenance','maintenance_provision','carrier_maintenance','operation_control_in_flight','carrier_ack_timeout','carrier_hello_timeout','cp2_waiting_ct_configuration'])assert.equal(isTransient(error),true,error);
 for(const error of ['HTTP/1.1 502 Bad Gateway','HTTP/1.1 503 Service Unavailable','HTTP/1.1 504 Gateway Timeout','cp2_uncertain_transport_not_closed','cp2_previous_operation_not_closed'])assert.equal(isTransient(error),true,error);
 for(const error of ['HTTP/1.1 401 Unauthorized','HTTP/1.1 403 Forbidden','identity_required','still_login_required:login_form','captcha timeout'])assert.equal(isTransient(error),false,error);
});
test('temporary transport failure retains only failed actions, reusing account and command',()=>{
 const record={id:'same-command',payload:{actions:[{stockAccountId:1},{stockAccountId:2},{stockAccountId:3}]}};
 const output={results:[{type:'stock_provision',details:{results:[{stockAccountId:1,ok:true},{stockAccountId:2,ok:false,error:'carrier_unavailable'},{stockAccountId:3,ok:false,error:'identity_required'}]}}]};
 const next=retryPlan(record,output,1000);assert.equal(next.id,record.id);assert.deepEqual(next.stockAccountIds,[2]);assert.equal(next.nextAttemptAt,31000);assert.equal(record.payload.actions.length,3);
});
test('retry survives restart with bounded delay and never retries identity or authentication errors',()=>{
 assert.equal(isTransient('timeout'),true);
 const record={id:'same',retryCount:999999,payload:{actions:[{stockAccountId:1}]}};
 const output={results:[{type:'stock_provision',error:'provision_lock_busy'}]};const next=retryPlan(JSON.parse(JSON.stringify(record)),output,1000);assert.equal(next.retryCount,1000000);assert.equal(next.nextAttemptAt,301000);
 for(const error of ['identity_required','configure_blocked_url_checkpoint','still_login_required:login_wall','unauthorized','captcha timeout'])assert.equal(isTransient(error),false);
 assert.equal(retryPlan(record,{results:[{type:'stock_provision',error:'identity_required'}]}),null);
 const queued={id:'same',payload:{actions:[{stockAccountId:2}]}};
 assert.equal(retryPlan(queued,{results:[{type:'stock_provision',details:{results:[{stockAccountId:2,profileName:'cidade-1',ok:false,error:'carrier_unavailable'}]}}]},1000),null);
});

test('lost interaction lease is a technical deferral, not invalid credentials',()=>{
 const retry=require('./stockProvisionRetry');for(const e of ['interaction_without_healthy_proxy_turn:cadastro','interaction_without_healthy_proxy_turn:virtus','mobile_transport_not_healthy','virtus_transport_lost_during_turn'])assert.equal(retry.isTransient(e),true,e);
 for(const e of ['still_login_required:login_form','invalid_cookie','checkpoint_captcha'])assert.equal(retry.isTransient(e),false,e);
});

test('a failed login measurement cannot block registration as invalid cookies',()=>{
 assert.equal(isTransient('still_login_required:probe_failed'),true);
 assert.equal(require('./accountProvisioningState').restriction('still_login_required:probe_failed'),null);
 assert.equal(isTransient('still_login_required:login_form'),false);
});

test('stopping an unfinished Virtus runtime is technical, not a failed password',()=>{
 assert.equal(isTransient('configure_virtus_stop_timeout'),true);
 assert.equal(require('./accountProvisioningState').restriction('configure_virtus_stop_timeout'),null);
 assert.equal(require('./loginFlowState').summarize({loginFlow:{stage:'incomplete',error:'configure_virtus_stop_timeout'}}).key,'technical_wait');
});

test('proxy proof timeouts and temporary HTML are deferrals, not exhausted cookie/password attempts',()=>{
 const {settle}=require('./accountProvisioningState');
 for(const error of ['prove_timeout:http_headers','prove_timeout:proxy_connect','prove_timeout:tls','cp2_http_invalid_json:530',"Unexpected token '<', \"<!DOCTYPE \"... is not valid JSON"]){assert.equal(isTransient(error),true,error);assert.equal(require('./accountProvisioningState').restriction(error),null)}
 assert.equal(isTransient('cp2_http_invalid_json:401'),false);assert.equal(isTransient('cp2_http_invalid_json:404'),false);
 return (async()=>{const d={perfis:{a:{provisioningPending:true,provisioningAttempts:4}}};await settle([{profileName:'a',ok:false,error:'prove_timeout:http_headers'}],{update:async f=>f(d),now:()=>1000});assert.equal(d.perfis.a.provisioningPending,true);assert.equal(d.perfis.a.provisioningAttempts,4);assert.equal(d.perfis.a.provisioningResult,undefined)})();
});
