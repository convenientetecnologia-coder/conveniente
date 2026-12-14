'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {VirtusTurn}=require('./virtusTurn'),scope=require('./accountWorkScope');
test('shared work waits for the existing Virtus visit and serializes the next visit without taking two chairs',async()=>{
 const events=[];let endVisit;const gate=new Promise(r=>endVisit=r);
 const lease={hop:{host:'proxy'},snapshot:()=>({healthy:true}),close:async()=>events.push('released')};
 const rail={flip:hop=>events.push(hop?'connected':'offline'),trafficSnapshot:()=>({}),allowTraffic(){},close:async()=>{}};
 const turn=new VirtusTurn({rail,prove:async()=>{},acquire:async()=>lease});
 const first=turn.run('observe',async()=>{events.push('visit');await gate;return {ok:true}});
 await new Promise(setImmediate);
 let admitted=0;const pending=scope.open(action=>turn.run('human',action,{acquire:async()=>{admitted++;return lease}}));
 await new Promise(setImmediate);assert.equal(admitted,0);endVisit();await first;
 const work=await pending;assert.equal(admitted,1);
 let next=false;const nextVisit=turn.run('observe',async()=>{next=true;return {ok:true}});await new Promise(setImmediate);assert.equal(next,false);
 await work.close();await nextVisit;assert.equal(next,true);await turn.close();
});
test('a deferred admission does not leave a caller waiting forever for an unopened work scope',async()=>{
 await assert.rejects(scope.open(async()=>({deferred:true})),/not_entered/);
});
