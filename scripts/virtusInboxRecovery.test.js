'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{run}=require('./virtusInboxRecovery');
const stuck={ok:false,state:'incomplete',reason:'virtus_inbox_not_settled',details:{reason:'loading',waitedMs:90500,unchangedMs:90500,freshNetwork:true,pendingRelevant:0}};
function fixture(){let healthy=true,operationId='one',reloads=0;const proxy={snapshot:()=>({state:healthy?'online':'offline',operationId}),turn:{lease:{snapshot:()=>({healthy})}}};return {page:{browser:()=>({__ctVirtusProxy:proxy}),evaluate:async()=>true,reload:async()=>{reloads++}},lose:()=>{healthy=false},next:()=>{operationId='two'},reloads:()=>reloads};}
test('stalled visible loading is repaired on the same chair and all checks rerun',async()=>{
 const f=fixture();let calls=0;const good={ok:true,state:'marketplace_ready'};
 assert.equal(await run({page:f.page,prepare:async()=>++calls===1?stuck:good}),good);
 assert.equal(calls,2);assert.equal(f.reloads(),1);
});
test('a failed retry stays incomplete and cannot reload repeatedly on the same chair',async()=>{
 const f=fixture();let calls=0;const prepare=async()=>{calls++;return stuck};
 assert.equal((await run({page:f.page,prepare})).ok,false);assert.equal(calls,2);
 await run({page:f.page,prepare});assert.equal(f.reloads(),1);assert.equal(calls,3);
 f.next();await run({page:f.page,prepare});assert.equal(f.reloads(),2);
});
test('quiet inbox, missing grid, short load and active requests never trigger repair',async()=>{
 for(const change of [{ok:true},{details:{...stuck.details,reason:'grid_missing'}},{details:{...stuck.details,unchangedMs:59000}},{details:{...stuck.details,waitedMs:89000}},{details:{...stuck.details,pendingRelevant:1}},{details:{...stuck.details,freshNetwork:false}},{state:'blocked',reason:'aymh_continue'}]){
  const f=fixture(),result={...stuck,...change};await run({page:f.page,prepare:async()=>result});assert.equal(f.reloads(),0);
 }
});
test('lost chair and planned offline prevent reload and a second preparation',async()=>{
 const f=fixture();let calls=0;
 await assert.rejects(run({page:f.page,prepare:async()=>{calls++;f.lose();return stuck}}),/interaction_without_healthy_proxy_turn/);
 assert.equal(f.reloads(),0);assert.equal(calls,1);
 const g=fixture();g.page.evaluate=async()=>false;await run({page:g.page,prepare:async()=>stuck});assert.equal(g.reloads(),0);
});
test('losing the chair during reload prevents the next browser action',async()=>{
 const f=fixture();let calls=0;f.page.reload=async()=>f.lose();
 await assert.rejects(run({page:f.page,prepare:async()=>{calls++;return stuck}}),/interaction_without_healthy_proxy_turn/);assert.equal(calls,1);
});
