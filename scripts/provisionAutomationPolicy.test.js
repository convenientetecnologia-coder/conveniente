'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{blocksPrimary}=require('./provisionAutomationPolicy');
const locked=(kind,nome)=>({active:true,lock:{owner:'fixture',meta:{kind,nome}}});
test('stock provisioning never pauses primary work on unrelated healthy accounts',()=>{
 for(const nome of ['', 'registering', 'serving'])assert.equal(blocksPrimary(locked('stock_provision','registering'),{nome}),false);
 assert.equal(blocksPrimary({active:true,lock:{owner:'stock_provision:legacy'}}),false);
});
test('login/configure remain exclusive to their target, not to the fleet',()=>{
 for(const kind of ['login_remediate','configure','admin_configure']){
  assert.equal(blocksPrimary(locked(kind,'target'),{nome:'target'}),true);
  assert.equal(blocksPrimary(locked(kind,'target'),{nome:'other'}),false);
  assert.equal(blocksPrimary(locked(kind,'target')),false);
  assert.equal(blocksPrimary(locked(kind,'target'),{nome:'target',operator:'fixture'}),false);
  assert.equal(blocksPrimary(locked(kind)),false);
 }
});
test('explicit open-all/close-all and unknown maintenance locks remain host scoped',()=>{
 for(const kind of ['open_all_map','close_all','renew_then_close','unknown']){
  assert.equal(blocksPrimary(locked(kind,'target'),{nome:'other'}),true);
  assert.equal(blocksPrimary(locked(kind)),true);
 }
 assert.equal(blocksPrimary({active:false}),false);
});

test('legacy login/configure locks without a target never suspend the host',()=>{
 for(const owner of ['configure:legacy','admin_configure:legacy','login_remediate:legacy']){
  assert.equal(blocksPrimary({active:true,lock:{owner}},{nome:'serving'}),false);
 }
});
