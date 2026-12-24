'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const batch=require('./marketplaceRenewBatch');
function fixture(){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'renew-cancel-')),now=Date.parse('2026-12-24T01:30:00-03:00'),id=crypto.randomUUID(),mans={a:{secret:'keep',marketplaceRenewBatch:{batchId:id,state:'pending',dueAt:now+3600000,expiresAt:now+86400000}},b:{marketplaceRenewBatch:{batchId:id,state:'completed',count:3}},c:{marketplaceRenewBatch:{batchId:crypto.randomUUID(),state:'pending'}}};
 const file=path.join(dir,'batch.json');fs.writeFileSync(file,JSON.stringify({batchId:id,config:{endAt:now+86400000},profiles:['a','b','c']}));
 return {dir,now,id,mans,file,store:{read:async n=>structuredClone(mans[n]),update:async(n,f)=>mans[n]=f(structuredClone(mans[n]))},close:()=>fs.rmSync(dir,{recursive:true,force:true})};
}
test('cancellation persists on pending cohort only, leaves completed and unrelated schedules intact, survives replay',async()=>{
 const f=fixture();try{const options={now:f.now,file:f.file,store:f.store},r=await batch.start({action:'cancel',batchId:f.id},options);assert.equal(r.ok,true);assert.equal(r.canceled,1);assert.equal(f.mans.a.secret,'keep');assert.equal(f.mans.a.marketplaceRenewBatch.state,'canceled');assert.equal(batch.decision(f.mans.a,f.now+7200000).shouldRun,false);assert.equal(batch.decision(f.mans.a,f.now+7200000).enabled,false);assert.equal(f.mans.b.marketplaceRenewBatch.state,'completed');assert.equal(f.mans.c.marketplaceRenewBatch.state,'pending');assert.equal((await batch.start({action:'cancel',batchId:f.id},options)).canceled,0);assert.equal(f.mans.a.marketplaceRenewBatch.canceledAt,f.now);}
 finally{f.close()}
});
test('a cancellation cannot consume another batch or acknowledge a failed durable write',async()=>{
 const f=fixture();try{await assert.rejects(batch.start({action:'cancel',batchId:crypto.randomUUID()},{now:f.now,file:f.file,store:f.store}),/mismatch/);const r=await batch.start({action:'cancel',batchId:f.id},{now:f.now,file:f.file,store:{...f.store,update:async()=>undefined}});assert.equal(r.ok,false);assert.equal(r.failed,1);assert.equal(f.mans.a.marketplaceRenewBatch.state,'pending');}finally{f.close()}
});
test('a canceled schedule cannot be resurrected by duplicate start delivery or a late result',async()=>{
 const f=fixture();try{await batch.start({action:'cancel',batchId:f.id},{now:f.now,file:f.file,store:f.store});const before=JSON.stringify(f.mans.a);batch.settle(f.mans.a,f.id,{ok:true,now:f.now+1000});assert.equal(JSON.stringify(f.mans.a),before);const cfg={batchId:f.id,requestedAt:f.now,date:'2026-12-24',start:'08:00',end:'23:00',scrollDaysMin:1,scrollDaysMax:40};await assert.rejects(batch.start(cfg,{now:f.now,file:f.file,store:f.store,profiles:[{nome:'a'}]}),/canceled/);}finally{f.close()}
});
test('the real renewal policy and dashboard status both disable a canceled round after its former due time',async()=>{
 const f=fixture();try{
  await batch.start({action:'cancel',batchId:f.id},{now:f.now,file:f.file,store:f.store});
  const module={exports:{}},vm=require('node:vm'),config={readServerConfigEffective:()=>({marketplaceRenew:{enabled:false}})};
  vm.runInNewContext(fs.readFileSync(require.resolve('./marketplaceRenewPlan'),'utf8'),{module,require:n=>n==='./manifestStore.js'?f.store:n==='./serverConfig.js'?config:require(n),Date,Intl,Math,Number,String,Object,Array});
  const decision=await module.exports.shouldAutoRenewAfterPublish('a',{nowMs:f.now+7200000});assert.equal(decision.shouldRun,false);assert.equal(decision.enabled,false);assert.equal(decision.reason,'batch_canceled');
  const status=await module.exports.getStatusSnapshot('a',{nowMs:f.now+7200000});assert.equal(status.marketplaceRenewEnabled,false);assert.equal(status.marketplaceRenewBatchState,'canceled');assert.equal(status.marketplaceRenewDueReached,false);
 }finally{f.close()}
});
