'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const source=fs.readFileSync(require.resolve('./worker'),'utf8').replace(/\r\n/g,'\n');
test('waiting for a provision chair does not consume the subsequent authentication budget',async()=>{
 const begin=source.indexOf("      if(isAccountProvisioningPending(nome)||/^stock_provision/i.test(String(operator||''))||require('./serverConfig').readServerConfigEffective().cadastro?.proxyEnabled===true){",source.indexOf('  async login_remediate('));
 const end=source.indexOf('      if (overrideHumanHold)',begin);assert.ok(begin>0&&end>begin);
 let now=1000;const events=[],order=[],ctx={nome:'a',operator:'stock_provision:test',op:'stock_provision:test',totalTimeoutMs:480000,_govPermitToken:'old-permit',supervisorClient:{releasePermit:async()=>order.push('release'),requestPermit:async()=>{order.push('permit');return{ok:true,token:'auth-permit'}}},provisionLock:{tryAcquire:o=>{order.push('host-lock');assert.equal(o.owner,'stock_provision:test');assert.equal(o.ttlMs,540000);return{ok:true}}},cadastroBrowser:null,deadlineAt:481000,isAccountProvisioningPending:()=>true,recordLoginFlow:async()=>{},prepareCadastroBrowser:async()=>{now+=600000;return{browser:'transport_fixture'}},Date:{now:()=>now},pushStep:e=>events.push(e),Math};ctx.timeLeftMs=()=>Math.max(0,ctx.deadlineAt-now);vm.createContext(ctx);
 await vm.runInContext('(async()=>{'+source.slice(begin,end)+'})()',ctx);
 assert.equal(ctx.timeLeftMs(),480000);assert.equal(events[0].admissionWaitMs,600000);assert.equal(events[0].authBudgetRemainingMs,480000);assert.equal(ctx.cadastroBrowser,'transport_fixture');
 assert.deepEqual(order,['release','permit','host-lock']);assert.equal(ctx._govPermitToken,'auth-permit');
 now+=120000;assert.equal(ctx.timeLeftMs(),360000);
});
