'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createProfileActionLock}=require('./profileActionLock');
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r});return {promise,resolve}};
const bounded=p=>{let timer;return Promise.race([p,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('action_deadlocked')),1000)})]).finally(()=>clearTimeout(timer))};

test('nested transport error rejects once and the next action can recover',async()=>{
 const lock=createProfileActionLock(),failure=Error('transport_interrupted');let attempts=0;
 const failed=lock.run('account',()=>lock.run('account',async()=>{attempts++;throw failure}));
 const following=lock.run('account',async()=> 'recovered');
 await assert.rejects(bounded(failed),error=>error===failure);
 assert.equal(await bounded(following),'recovered');
 assert.equal(attempts,1);assert.equal(lock.pendingCount(),0);
});
test('an owner can handle a nested error and keep its place until completion',async()=>{
 const lock=createProfileActionLock(),entered=deferred(),finish=deferred(),events=[];
 const owner=lock.run('account',async()=>{
  try{await lock.run('account',()=>{throw Error('step_failed')})}catch{events.push('handled')}
  entered.resolve();await finish.promise;events.push('owner_finished');
 });
 await bounded(entered.promise);
 const next=lock.run('account',()=>events.push('next'));
 await Promise.resolve();assert.deepEqual(events,['handled']);
 finish.resolve();await bounded(Promise.all([owner,next]));
 assert.deepEqual(events,['handled','owner_finished','next']);assert.equal(lock.pendingCount(),0);
});
test('same-profile calls stay in FIFO order after an outer failure',async()=>{
 const lock=createProfileActionLock(),gate=deferred(),events=[];
 const first=lock.run('account',async()=>{events.push(1);await gate.promise;throw Error('failed')});
 const second=lock.run('account',()=>events.push(2));
 const third=lock.run('account',()=>events.push(3));
 const rejection=assert.rejects(first,/failed/);gate.resolve();
 await bounded(Promise.all([rejection,second,third]));
 assert.deepEqual(events,[1,2,3]);assert.equal(lock.pendingCount(),0);
});
test('a slow account does not block another account',async()=>{
 const lock=createProfileActionLock(),gate=deferred();
 const first=lock.run('a',()=>gate.promise);
 assert.equal(await bounded(lock.run('b',()=> 'independent')),'independent');
 assert.equal(lock.pendingCount(),1);gate.resolve();await first;assert.equal(lock.pendingCount(),0);
});
test('completing the owner retains a queued successor and later queued work',async()=>{
 const lock=createProfileActionLock(),secondGate=deferred(),entered=deferred();
 const first=lock.run('a',()=>1),second=lock.run('a',async()=>{entered.resolve();await secondGate.promise;return 2});
 await bounded(Promise.all([first,entered.promise]));assert.equal(lock.pendingCount(),1);
 const third=lock.run('a',()=>3);secondGate.resolve();
 assert.deepEqual(await bounded(Promise.all([second,third])),[2,3]);assert.equal(lock.pendingCount(),0);
});
test('a callback inherited from a completed action cannot bypass the current owner',async()=>{
 const lock=createProfileActionLock(),later=deferred(),currentGate=deferred(),entered=deferred(),events=[];
 let detached;
 await lock.run('a',()=>{detached=later.promise.then(()=>lock.run('a',()=>events.push('later')))});
 const current=lock.run('a',async()=>{entered.resolve();await currentGate.promise;events.push('current')});
 await bounded(entered.promise);later.resolve();await new Promise(r=>setImmediate(r));
 assert.deepEqual(events,[]);currentGate.resolve();await bounded(Promise.all([current,detached]));
 assert.deepEqual(events,['current','later']);assert.equal(lock.pendingCount(),0);
});
test('a long waiter reports its owner without releasing or repeating the active action',async()=>{
 const gate=deferred(),notice=deferred();let calls=0;
 const lock=createProfileActionLock({waitNoticeMs:5,onWait:e=>notice.resolve(e)});
 const owner=lock.run('account',async()=>{calls++;await gate.promise});
 const next=lock.run('account',()=>{calls++});
 const report=await bounded(notice.promise);assert.equal(report.nome,'account');assert.ok(report.ownerStack.includes('profileActionLock.test.js'));assert.equal(calls,1);
 gate.resolve();await bounded(Promise.all([owner,next]));assert.equal(calls,2);assert.equal(lock.pendingCount(),0);
});
