'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(require.resolve('./robe'),'utf8');
test('production compose target defaults to 120-180 seconds with real elapsed-time credit',()=>{
 const a=source.indexOf('const ROBE_POST_HUMANIZE_ENABLED'),b=source.indexOf('async function waitBeforeComposeAction(',a);
 for(const draw of [0,.5,.999999]){
  const math=Object.create(Math);math.random=()=>draw;
  const create=vm.runInNewContext(source.slice(a,b)+';createComposeTimingPlan',{process:{env:{}},Math:math,Date,jitter:(lo,hi)=>lo+Math.floor(draw*(hi-lo+1))});
  const plan=create();assert(plan.totalTargetMs>=120000&&plan.totalTargetMs<=180000);assert.equal(plan.creditElapsed,true);
  assert.equal(Object.values(plan.slots).reduce((a,b)=>a+b,0),plan.totalTargetMs);
 }
});
test('slow typing and readiness consume the target instead of adding another 2-3 minute wait',async()=>{
 const a=source.indexOf('async function waitBeforeComposeAction('),b=source.indexOf('// PATCH MILITAR',a);let now=100000;
 const waits=[],run=vm.runInNewContext(source.slice(a,b)+';waitBeforeComposeAction',{
  Date:{now:()=>now},Math,Number,Error,Object,stepLog:{appendJSONL(){}},require:key=>key==='./robeComposeReady'?{ensure:async()=>({ready:true})}:key==='./interactionBudget'?{timeout:(_page,n)=>n}:{wait:async(_page,n)=>{waits.push(n);now+=n}}
 });
 const plan={enabled:true,creditElapsed:true,startedAt:now,slots:{before_title:30000,before_description:60000,before_publish:60000}};
 await run(plan,'before_title',{page:{}});now+=120000;
 // Description readiness is separate; here the already-completed typing is credited.
 await run(plan,'before_publish',{page:{}});assert.deepEqual(waits,[30000,0]);
});
