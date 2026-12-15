'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {Policy}=require('./virtusSchedulePolicy');
const minute=60000;
test('confirmed empty visits back off 15-30, 45-75 and 90-140 minutes; unconfirmed reads never count',()=>{
 let now=1000000;const p=new Policy({clock:()=>now,random:()=>0});
 assert.equal(p.checked({ready:false,pending:false}).close,false);assert.equal(p.snapshot().emptyStreak,0);
 for(const [n,delay] of [[1,15],[2,45],[3,90],[3,90]]){p.opened();const r=p.checked({ready:true,pending:false});assert.equal(r.close,true);assert.equal(p.snapshot().emptyStreak,n);assert.equal(r.nextOpenAt,now+delay*minute);now=r.nextOpenAt;}
});
test('a real inbound renews the deadline and 25 minutes of silence apply after the initial floor',()=>{
 let now=10000000;const p=new Policy({clock:()=>now,random:()=>0.999999});p.opened();p.checked({ready:true,pending:false});
 assert(p.incoming(now,'a'));assert.equal(p.snapshot().emptyStreak,0);assert(p.snapshot().hotUntil>=now+89*minute);
 now+=24*minute;assert.equal(p.checked({ready:true,pending:false}).close,false);
 assert(p.incoming(now,'b'));const renewed=p.snapshot().hotUntil;assert.equal(p.incoming(now,'b'),false);
 now+=25*minute;const r=p.checked({ready:true,pending:false});assert(r.close);assert(r.nextOpenAt>=now+15*minute&&r.nextOpenAt<=now+30*minute);assert(renewed>now);
});
test('hot floor survives a restart and a work interruption, without redrawing on each message',()=>{
 for(const [r,minutes] of [[0,35],[1,45]]){
  let now=5000000;
  const p=new Policy({clock:()=>now,random:()=>r});
  assert(p.incoming(now,'chat'));
  const floor=now+minutes*minute;
  assert.equal(p.snapshot().hotMinUntil,floor);
  now+=minute;assert(p.incoming(now,'chat'));
  assert.equal(p.snapshot().hotMinUntil,floor);
  p.resumeSoon();now=floor-1;
  const restored=new Policy({state:p.snapshot(),clock:()=>now,random:()=>r});
  restored.opened();assert.equal(restored.snapshot().phase,'hot');
  assert.equal(restored.checked({ready:true}).close,false);
  now=floor;assert.equal(restored.checked({ready:true}).close,true);
 }
});
test('pending work and unread messages prevent cold closure; future/old inbound cannot create a hot account',()=>{
 let now=9000000;const p=new Policy({clock:()=>now,random:()=>0});p.opened();
 assert.equal(p.checked({ready:true,pending:true}).close,false);assert.equal(p.checked({ready:true,pending:false,busy:true}).close,false);
 assert.equal(p.incoming(now+10000,'future'),false);assert.equal(p.incoming(now-31*minute,'old'),false);assert.equal(p.snapshot().emptyStreak,0);
});
test('persisted rest survives restart and new accounts receive independent opening jitter',()=>{
 let now=1000000;const p=new Policy({clock:()=>now,random:()=>.5});p.opened();const r=p.checked({ready:true,pending:false});
 const restored=new Policy({state:p.snapshot(),clock:()=>now,random:()=>.5});assert.equal(restored.mayOpen(),false);now=r.nextOpenAt;assert.equal(restored.mayOpen(),true);
 const fresh=new Policy({clock:()=>now,random:()=>.5});assert(fresh.deferInitial()>now);assert.equal(fresh.snapshot().emptyStreak,0);
});
