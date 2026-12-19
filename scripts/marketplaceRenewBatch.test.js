'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto'),vm=require('node:vm');
const batch=require('./marketplaceRenewBatch');
const at=s=>Date.parse(s+'-03:00');
function fixture(now=at('2026-12-04T09:00:00')){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'renew-once-')),mans={a:{accountFlags:{marketplaceRenewDoneDay:'2026-12-04'}},b:{},c:{}},writes=[];
 const store={read:async n=>structuredClone(mans[n]),update:async(n,fn)=>(mans[n]=fn(structuredClone(mans[n]||{})))};
 const config={writeServerConfigAtomic:p=>{writes.push(p);return {ok:true}},readServerConfigEffective:()=>({marketplaceRenew:{enabled:false}})};
 const options={now,file:path.join(dir,'batch.json'),profiles:Object.keys(mans).map(nome=>({nome})),store,config};
 const payload={batchId:crypto.randomUUID(),requestedAt:now,date:'2026-12-04',start:'08:00',end:'23:00',scrollDaysMin:10,scrollDaysMax:30};
 const planModule={exports:{}};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'marketplaceRenewPlan.js'),'utf8'),{module:planModule,require:n=>n==='./manifestStore.js'?store:n==='./serverConfig.js'?config:require(n),Date,Intl,Math,Number,String,Object,Array});
 return {dir,mans,writes,store,config,options,payload,plan:planModule.exports,close:()=>fs.rmSync(dir,{recursive:true,force:true})};
}
test('one durable schedule per account survives redelivery/restart, stops daily mode and does not repeat the next day',async()=>{
 const f=fixture();try{
  const r=await batch.start(f.payload,f.options);assert.equal(r.scheduled,3);assert.equal(f.writes[0].payload.marketplaceRenew.enabled,false);
  for(const p of Object.values(f.mans)){assert.ok(p.marketplaceRenewBatch.dueAt>=f.options.now);assert.ok(p.marketplaceRenewBatch.dueAt<at('2026-12-04T23:00:00'));assert.ok(p.marketplaceRenewBatch.scrollDays>=10&&p.marketplaceRenewBatch.scrollDays<=30)}
  const due=f.mans.a.marketplaceRenewBatch.dueAt;
  const d=await f.plan.shouldAutoRenewAfterPublish('a',{nowMs:due});assert.equal(d.shouldRun,true,'earlier daily completion does not consume an explicit new round');
  await f.plan.markDoneToday('a',{count:4,renewed:true,outcome:'renewed',batchId:f.payload.batchId,nowMs:due+1000});
  const after=JSON.stringify(f.mans.a.marketplaceRenewBatch);
  assert.equal((await batch.start(f.payload,{...f.options,now:f.options.now+5000})).completed,1);
  assert.equal(JSON.stringify(f.mans.a.marketplaceRenewBatch),after);assert.equal(f.writes.length,1);
  assert.equal((await f.plan.shouldAutoRenewAfterPublish('a',{nowMs:due+5000})).shouldRun,false);
  assert.equal((await f.plan.getStatusSnapshot('a',{nowMs:at('2026-12-05T10:00:00')})).marketplaceRenewDoneToday,false);
  assert.equal((await f.plan.shouldAutoRenewAfterPublish('b',{nowMs:at('2026-12-05T10:00:00')})).reason,'batch_expired');
 }finally{f.close()}
});
test('assignment is reproducible, distributed and handles overnight windows and end-of-window boundaries',()=>{
 const now=at('2026-12-04T21:00:00'),cfg=batch.normalize({batchId:crypto.randomUUID(),requestedAt:now,date:'2026-12-04',start:'22:00',end:'02:00',scrollDaysMin:10,scrollDaysMax:30},now);
 const all=Array.from({length:100},(_,i)=>batch.plan('account-'+i,cfg));
 assert.ok(new Set(all.map(p=>p.dueAt)).size>50);assert.ok(new Set(all.map(p=>p.scrollDays)).size>15);
 for(const p of all){assert.ok(p.dueAt>=at('2026-12-04T22:00:00')&&p.dueAt<at('2026-12-05T02:00:00'));assert.deepEqual(batch.plan('account-'+all.indexOf(p),cfg),p)}
 assert.equal(batch.decision({marketplaceRenewBatch:all[0]},all[0].dueAt-1).shouldRun,false);
 assert.equal(batch.decision({marketplaceRenewBatch:all[0]},cfg.endAt).shouldRun,false);
 assert.throws(()=>batch.normalize({...cfg,start:'22:00',end:'22:00'},now),/window_invalid/);
 assert.throws(()=>batch.normalize({...cfg,date:'2026-02-30'},now),/date_invalid/);
});
test('failures retry within the round only, with bounded attempts, while successful accounts do not repeat',async()=>{
 const f=fixture();try{
  await batch.start(f.payload,f.options);let t=f.mans.a.marketplaceRenewBatch.dueAt;
  for(let i=0;i<3;i++){await batch.recordResult('a',f.payload.batchId,{ok:false,error:'network',now:t},{store:f.store});assert.equal(batch.decision(f.mans.a,t+1).shouldRun,false);t+=15*60000;}
  assert.equal(batch.state(f.mans.a,t).state,'failed');assert.equal(batch.decision(f.mans.a,t).shouldRun,false);
  assert.equal(batch.state(f.mans.b,f.options.now).state,'pending');
  await assert.rejects(batch.start({...f.payload,batchId:crypto.randomUUID()},f.options),/already_active/);
  await assert.rejects(batch.start({...f.payload,scrollDaysMin:11},f.options),/payload_changed/);
 }finally{f.close()}
});
test('partial persistence is reported and the same command repairs only missing plans without moving completed accounts',async()=>{
 const f=fixture();try{
  let fail=true;const update=f.store.update;f.store.update=async(n,fn)=>{if(n==='b'&&fail)return undefined;return update(n,fn)};
  const first=await batch.start(f.payload,f.options);assert.equal(first.ok,false);assert.equal(first.failed,1);
  await batch.recordResult('a',f.payload.batchId,{ok:true,count:2,now:f.options.now},{store:f.store});fail=false;
  const retry=await batch.start(f.payload,f.options);assert.equal(retry.ok,true);assert.equal(retry.completed,1);assert.equal(f.mans.a.marketplaceRenewBatch.count,2);
 }finally{f.close()}
});
test('a new round on the same day resets availability checks and read-only preview writes nothing',async()=>{
 const f=fixture();try{
  const preview=batch.preview(f.payload,{now:f.options.now,profiles:f.options.profiles});
  assert.equal(preview.total,3);assert.equal(fs.existsSync(f.options.file),false);assert.equal(f.writes.length,0);assert.equal(f.mans.a.marketplaceRenewBatch,undefined);
  await batch.start(f.payload,f.options);
  f.mans.a.accountFlags={marketplaceRenewAvailabilityDay:'2026-12-04',marketplaceRenewAvailabilityAttempts:2};
  const snapshot={hasHeader:true,availabilityChecked:true,loading:false,offline:false,renewBtn:{enabled:false}};
  const result=await require('./renewFinalAvailability').record('a',{snapshot,store:f.store,nowMs:f.options.now});
  assert.equal(result.eligibilityChecks,1);assert.equal(result.ok,false);
  for(const n of Object.keys(f.mans))await batch.recordResult(n,f.payload.batchId,{ok:true,now:f.options.now},{store:f.store});
  const next={...f.payload,batchId:crypto.randomUUID()};await batch.start(next,f.options);
  assert.equal(f.mans.a.marketplaceRenewBatch.state,'pending');
  const fresh=await require('./renewFinalAvailability').record('a',{snapshot,store:f.store,nowMs:f.options.now});assert.equal(fresh.eligibilityChecks,1);
  await assert.rejects(batch.start(f.payload,f.options),/already_finished/);
 }finally{f.close()}
});
test('the actual post-publish handler shares the normal renewal engine, completes once and records technical failure',async()=>{
 const f=fixture();try{
  await batch.start(f.payload,f.options);f.mans.a.marketplaceRenewBatch.dueAt=Date.now()-1000;f.mans.a.marketplaceRenewBatch.expiresAt=Date.now()+3600000;
  let runs=0,fail=false;const module={exports:{}};
  const dependencies={'./marketplaceRenewPlan.js':f.plan,'./marketplaceRenewListings.js':{runMarketplaceRenewListings:async()=>{runs++;if(fail)throw Error('network_lost');return {ok:true,renewed:true,renewedCount:3,reason:'renewed'}}},'./marketplaceRenewBatch':{recordResult:(n,id,r)=>batch.recordResult(n,id,r,{store:f.store})},'./flowAlertFlags.js':{shouldClearRenewError:()=>true,clearRenewError:async()=>{},shouldMarkRenewError:()=>false},'./provisionAudit.js':{append:()=>{}},'./stepLog.js':{},'./logger.js':{info:()=>{}}};
  dependencies['./marketplacePostSafety']={accountEligibility:async()=>({allowed:true})};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'robePostPublishRenew.js'),'utf8'),{module,require:n=>dependencies[n]||require(n),Date,Math,Number,String,Object});
  const run=module.exports.runRobeAutoRenew;
  assert.equal((await run({nome:'a',page:{}})).ok,true);assert.equal(f.mans.a.marketplaceRenewBatch.state,'completed');
  await run({nome:'a',page:{}});assert.equal(runs,1);
  f.mans.b.marketplaceRenewBatch.dueAt=Date.now()-1000;f.mans.b.marketplaceRenewBatch.expiresAt=Date.now()+3600000;fail=true;
  assert.equal((await run({nome:'b',page:{}})).ok,false);assert.equal(f.mans.b.marketplaceRenewBatch.attempts,1);assert.equal(f.mans.b.marketplaceRenewBatch.lastError,'network_lost');
 }finally{f.close()}
});
