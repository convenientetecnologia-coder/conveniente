'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{proven}=require('./retiredIndexLock');
test('only the completed exact Index replacement can retire its predecessor operation lock',()=>{
 const r={phase:'index_restarted',oldIndexPid:7700,newIndexPid:11592,startedAt:2000};
 assert.equal(proven(r,7700,11592,1000),true);
 for(const patch of [{phase:'scheduled'},{newIndexPid:100},{oldIndexPid:123},{startedAt:999}])assert.equal(proven({...r,...patch},7700,11592,1000),false);
 assert.equal(proven(r,11592,11592,1000),false);assert.equal(proven(r,7700,11592,3000),false);assert.equal(proven(r,7700,11592,NaN),false);
});

test('bounded exact predecessor chain preserves evidence through another full restart',()=>{
 const previous={phase:'index_restarted',oldIndexPid:7700,newIndexPid:11592,startedAt:2000};
 const latest={phase:'index_restarted',oldIndexPid:11592,newIndexPid:12345,startedAt:4000,previousIndexRestarts:[previous]};
 assert.equal(proven(latest,7700,12345,1000),true);
 assert.equal(proven({...latest,previousIndexRestarts:[{...previous,newIndexPid:999}]},7700,12345,1000),false);
 assert.equal(proven({...latest,previousIndexRestarts:[{...previous,startedAt:5000}]},7700,12345,1000),false);
 assert.equal(proven(latest,7700,12345,3000),false);
});
