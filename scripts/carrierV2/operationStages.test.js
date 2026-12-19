'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),stages=require('./operationStages');
test('each new advertisement has its own unknown/confirmed stage and cannot skip a confirmation',()=>{
 const row={type:'publish',sent:true,result:'confirmed'};
 stages.begin(row,'publish_2',1);assert.equal(row.result,'unknown');assert.equal(row.stageResults.publish.state,'confirmed');
 assert.throws(()=>stages.begin(row,'publish_3',2),/previous_publication_unconfirmed/);
 assert.equal(stages.begin(row,'publish_2',2),false);stages.confirm(row,3,'publish_2');
 assert.equal(stages.begin(row,'publish_2',4),false);
 stages.begin(row,'publish_3',5);assert.equal(row.result,'unknown');assert.equal(row.stageResults.publish_2.state,'confirmed');
 stages.confirm(row,6,'publish_3');assert.equal(row.result,'confirmed');
 assert.throws(()=>stages.begin(row,'publish_11'),/invalid_account_stage/);
});
test('later unconfirmed side effect never borrows an earlier publish confirmation',()=>{
 const row={type:'publish',sent:true,result:'confirmed'};assert.equal(stages.begin(row,'identity',1),true);
 assert.equal(row.result,'unknown');assert.equal(row.stageResults.publish.state,'confirmed');assert.equal(stages.begin(row,'identity',2),false);
 stages.confirm(row,3,'identity');assert.equal(row.stageResults.identity.state,'confirmed');
 stages.begin(row,'renew',4);assert.equal(row.result,'unknown');assert.equal(row.stageResults.identity.state,'confirmed');stages.confirm(row,5);
 stages.begin(row,'virtus',6);assert.equal(row.result,'unknown');assert.equal(row.stageResults.renew.state,'confirmed');
 assert.throws(()=>stages.begin({type:'identity'},'renew'),/invalid_account_stage/);
});
test('failed identity does not block renewal or Virtus and their successes do not erase that failure',()=>{
 const row={type:'publish',sent:true,result:'confirmed'};
 stages.begin(row,'identity',1);stages.begin(row,'renew',2);
 assert.equal(row.stageResults.publish.state,'confirmed');assert.equal(row.stageResults.identity.state,'unknown');
 assert.throws(()=>stages.confirm(row,3,'identity'),/confirmation_mismatch/);
 stages.confirm(row,4,'renew');assert.equal(row.stageResults.renew.state,'confirmed');assert.equal(row.result,'unknown');
 stages.begin(row,'virtus',5);stages.confirm(row,6,'virtus');
 assert.equal(row.stageResults.virtus.state,'confirmed');assert.equal(row.stageResults.identity.state,'unknown');assert.equal(row.result,'unknown');
});
