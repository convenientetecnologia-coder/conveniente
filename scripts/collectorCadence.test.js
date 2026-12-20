'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),cadence=require('./collectorCadence');
test('collector pacing scales UI waits and keeps technical deadlines explicit',()=>{
 assert.equal(cadence.milliseconds(700),5600);assert.equal(cadence.milliseconds(1200),9600);assert.equal(cadence.milliseconds(110000),880000);
});
test('collector scope aborts slow UI work and never resumes it in the next job',async()=>{
 let old=0;await assert.rejects(cadence.run(25,async()=>{await cadence.pause(100);old++}),/budget_insufficient|job_timeout/);assert.equal(old,0);
 assert.equal(await cadence.run(100,async()=>{cadence.guard();return 42}),42);
 await assert.rejects(cadence.run(15,async()=>{await new Promise(r=>setTimeout(r,30));cadence.guard();old++}),/job_timeout/);
 await new Promise(r=>setTimeout(r,40));assert.equal(old,0);
});
