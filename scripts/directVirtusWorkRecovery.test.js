'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(require.resolve('./worker'),'utf8');
test('a confirmed rest across restart does not keep the fleet waiting, initial jitter and expired rest still count',()=>{
 const start=source.indexOf('if (want.active !== true || controllers.has(n)) continue;',source.indexOf('let ramDeniedPending = []'));
 const end=source.indexOf('const rm = robeMeta[n]',start);
 assert(start>0&&end>start);
 const probe=vm.runInNewContext('(direct,s)=>{let count=0;const directScheduleEnabled=()=>direct,directVirtusScheduler={snapshot:()=>s,mayOpen:()=>s.nextOpenAt<=Date.now()},controllers=new Map(),want={active:true};for(const n of ["fixture"]){'+source.slice(start,end).replace(/try\s*\{\s*$/,'')+'count++;}return count;}',{Date});
 const rest={phase:'rest',lastCheckAt:Date.now()-30000,nextOpenAt:Date.now()+100000};
 assert.equal(probe(true,rest),0);
 for(const other of [{lastCheckAt:0},{nextOpenAt:Date.now()-1},{phase:'hot'}])assert.equal(probe(true,{...rest,...other}),1);
 assert.equal(probe(false,rest),1);
});
test('sleeping Virtus does not freeze the independent Robe clock or postpone a due posting',async()=>{
 const a=source.indexOf('async function normalizeCooldown('),b=source.indexOf('\nfunction _robeBlockedByFromMeta',a);let man={robeCooldownUntil:Date.now()+60000},writes=0;
 const normalize=vm.runInNewContext(source.slice(a,b)+';normalizeCooldown',{Date,Math,Number,controllers:new Map(),robeMeta:{},directRobeClockRuns:()=>true,manifestStore:{read:async()=>man,update:async(n,fn)=>{writes++;man=fn(man)}},require:id=>id==='./robeRhythm'?{ownsCooldown:()=>false}:id==='./marketplaceIdentityState'?{holdUntil:()=>0}:require(id),issues:{append:async()=>{}},releaseLimitPostingIfExpired:async()=>{}});
 assert(await normalize('fixture')>=58);assert.equal(writes,0);assert(man.robeCooldownUntil>0);
 man={robeCooldownUntil:0,robeCooldownRemainingMs:5000};assert(await normalize('fixture')<=5);assert.equal(man.robeCooldownRemainingMs,0);assert(man.robeCooldownUntil>Date.now());
 man={robeCooldownUntil:Date.now()-1000};assert.equal(await normalize('fixture'),0);
});
test('queued reply or final collection wakes one scheduled account once and respects human/off/provisioning holds',async()=>{
 const a=source.indexOf('const directTaskWakes='),b=source.indexOf('\nfunction installHybridAccountLifecycle',a);let opened=0,started=0,want={active:true,virtus:'on'},pending=false,release;
 const gate=new Promise(r=>release=r);
 const wake=vm.runInNewContext(source.slice(a,b)+';wakeDirectForTask',{Map,controllers:new Map(),directScheduleEnabled:()=>true,accountHost:{workPending:()=>false},readJsonFile:()=>({perfis:{fixture:want}}),desiredPath:'fixture',isAccountProvisioningPending:()=>pending,directVirtusScheduler:{snapshot:()=>({lastCheckAt:1})},activateOnce:async()=>{opened++;await gate;return {ok:true}},start_work:async()=>started++});
 const first=wake('fixture'),second=wake('fixture');release();await Promise.all([first,second]);assert.equal(opened,1);assert.equal(started,1);
 for(const value of [{active:false},{active:true,humanHold:true},{active:true,virtus:'off'}]){want=value;await wake('fixture');}want={active:true};pending=true;await wake('fixture');assert.equal(opened,1);
});
test('supplementary navigation page survives cleanup without preserving unrelated extra pages',async()=>{
 const hygiene=require('./robeTabHygiene');let navClosed=false,junkClosed=false;
 const main={url:()=> 'https://www.facebook.com/messages/',isClosed:()=>false};
 const nav={__ctSessionNavigation:true,url:()=> 'https://www.facebook.com/',isClosed:()=>navClosed,close:async()=>{navClosed=true}};
 const junk={url:()=> 'https://www.facebook.com/extra',isClosed:()=>junkClosed,close:async()=>{junkClosed=true},evaluate:async()=>{}};
 const browser={pages:async()=>[main,nav,junk]};await hygiene.closeRedundantVirtusTabs(browser,{keepPage:main,nome:'fixture'});assert.equal(navClosed,false);assert.equal(junkClosed,true);
});
