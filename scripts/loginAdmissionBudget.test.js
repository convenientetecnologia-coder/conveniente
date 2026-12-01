'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const source=fs.readFileSync(require.resolve('./worker'),'utf8').replace(/\r\n/g,'\n');
test('waiting for a provision chair does not consume the subsequent authentication budget',async()=>{
 const begin=source.indexOf("      if(isAccountProvisioningPending(nome)||/^stock_provision/i.test(String(operator||''))||require('./serverConfig').readServerConfigEffective().cadastro?.proxyEnabled===true){",source.indexOf('  async login_remediate('));
 const end=source.indexOf('      if (overrideHumanHold)',begin);assert.ok(begin>0&&end>begin);
 let now=1000;const events=[],ctx={nome:'a',operator:'stock_provision:test',cadastroBrowser:null,deadlineAt:481000,isAccountProvisioningPending:()=>true,recordLoginFlow:async()=>{},prepareCadastroBrowser:async()=>{now+=600000;return{browser:'transport_fixture'}},Date:{now:()=>now},pushStep:e=>events.push(e),Math};ctx.timeLeftMs=()=>Math.max(0,ctx.deadlineAt-now);vm.createContext(ctx);
 await vm.runInContext('(async()=>{'+source.slice(begin,end)+'})()',ctx);
 assert.equal(ctx.timeLeftMs(),480000);assert.equal(events[0].admissionWaitMs,600000);assert.equal(events[0].authBudgetRemainingMs,480000);assert.equal(ctx.cadastroBrowser,'transport_fixture');
 now+=120000;assert.equal(ctx.timeLeftMs(),360000);
});
