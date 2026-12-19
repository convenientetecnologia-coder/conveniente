'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{record}=require('./renewFinalAvailability'),alerts=require('./flowAlertFlags');
test('only two complete final-screen checks stop further daily attempts; neither counts as a renewal',async()=>{
 let manifest={},writes=0;const store={update:async(n,fn)=>{manifest=fn(manifest);writes++}},snapshot={hasHeader:true,loading:false,availabilityChecked:true,renewBtn:{enabled:false}},nowMs=1795980000000;
 const first=await record('test',{snapshot,store,nowMs});assert.equal(first.ok,false);assert.equal(first.reason,'renew_final_retry_pending');assert.equal(alerts.shouldMarkRenewError(first),false);assert.equal(alerts.shouldClearRenewError(first),true);
 const second=await record('test',{snapshot,store,nowMs:nowMs+100000});assert.equal(second.ok,true);assert.equal(second.renewed,false);assert.equal(second.renewedCount,0);assert.equal(second.reason,'renew_final_unavailable_today');assert.equal(writes,2);
 const nextDay=await record('test',{snapshot,store,nowMs:nowMs+86400000});assert.equal(nextDay.eligibilityChecks,1);assert.equal(nextDay.ok,false);
});
test('loading, lost proxy, absent screen and a usable button cannot be counted as empty availability',async()=>{
 const store={update:async()=>{throw Error('must_not_write')}};
 for(const snapshot of [null,{hasHeader:false},{hasHeader:true,loading:true},{hasHeader:true,renewBtn:{enabled:true}}])assert.equal(await record('test',{snapshot,store}),null);
 assert.equal(await record('test',{snapshot:{hasHeader:true,loading:false},healthy:false,store}),null);
});

test('auto post-publish flow retries once then marks the day checked without counting success; third posting does not renew again',async()=>{
 const fs=require('fs'),vm=require('vm'),path=require('path');let engineCalls=0,done=false,cleared=0,markedErrors=0,marks=[];const results=[{ok:false,reason:'renew_final_retry_pending',renewed:false,renewedCount:0},{ok:true,reason:'renew_final_unavailable_today',renewed:false,renewedCount:0}];
 const dependencies={'./marketplaceRenewListings.js':{runMarketplaceRenewListings:async()=>{engineCalls++;return results.shift()}},'./marketplaceRenewPlan.js':{todaySaoPaulo:()=> 'today',shouldAutoRenewAfterPublish:async()=>({shouldRun:!done,reason:done?'already_done_today':null,scrollDays:46}),markDoneToday:async(n,details)=>{marks.push(details);done=true}},'./flowAlertFlags.js':{...alerts,clearRenewError:async()=>cleared++,setRenewError:async()=>markedErrors++},'./provisionAudit.js':{append:()=>{}},'./stepLog.js':{appendJSONL:()=>{}},'./logger.js':{info:()=>{}}};
 dependencies['./marketplacePostSafety']={accountEligibility:async()=>({allowed:true})};
 const context={require:n=>dependencies[n],module:{exports:{}},Date,Math,Number,String,Object};vm.runInNewContext(fs.readFileSync(path.join(__dirname,'robePostPublishRenew.js'),'utf8'),context);const run=context.module.exports.runRobeAutoRenew;
 assert.equal((await run({page:{},nome:'test'})).ok,false);assert.equal(done,false);assert.equal((await run({page:{},nome:'test'})).ok,true);assert.equal((await run({page:{},nome:'test'})).skipped,true);assert.equal(engineCalls,2);assert.equal(markedErrors,0);assert.equal(cleared,2);assert.equal(marks.length,1);assert.equal(marks[0].renewed,false);assert.equal(marks[0].count,0);assert.equal(marks[0].outcome,'renew_final_unavailable_today');
});

test('account card shows the unavailable-day outcome without a green renewed claim',()=>{
 const fs=require('fs'),vm=require('vm'),path=require('path'),source=fs.readFileSync(path.join(__dirname,'../public/index.html'),'utf8'),a=source.indexOf('        if (p.marketplaceRenewBatchId) {'),b=source.indexOf('// ------- COOLDOWN',a);assert.ok(a>0&&b>a);const pills=[];
 vm.runInNewContext(source.slice(a,b),{p:{marketplaceRenewEnabled:true,marketplaceRenewDoneToday:true,marketplaceRenewOutcome:'renew_final_unavailable_today',renovadosAt:null},titleRow:{append:p=>pills.push(p)},buildPill:(label,kind)=>({label,kind})});assert.equal(pills.filter(p=>p.label==='Renovou - sim'||p.label==='Renovação: sim').length,0);assert.equal(pills[0].label,'Renovação: sem aptos confirmados');
 pills.length=0;
 vm.runInNewContext(source.slice(a,b),{p:{marketplaceRenewBatchId:'round',marketplaceRenewBatchState:'completed',marketplaceRenewOutcome:'renew_final_unavailable_today'},titleRow:{append:p=>pills.push(p)},buildPill:(label,kind)=>({label,kind})});assert.equal(pills[0].label,'Rodada: sem aptos confirmados');assert.equal(pills[0].kind,'info');
});
