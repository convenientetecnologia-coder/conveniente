'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {Policy}=require('./virtusSchedulePolicy');
const minute=60000;
test('confirmed empty visits back off by commercial band; unconfirmed reads never count',()=>{
 let now=Date.parse('2026-12-15T10:00:00-03:00');const p=new Policy({clock:()=>now,random:()=>0});
 assert.equal(p.checked({ready:false,pending:false}).close,false);assert.equal(p.snapshot().emptyStreak,0);
 for(const [n,delay] of [[1,10],[2,28],[3,55],[3,55]]){p.opened();const r=p.checked({ready:true,pending:false});assert.equal(r.close,true);assert.equal(p.snapshot().emptyStreak,n);assert.equal(r.nextOpenAt,now+delay*minute);now=r.nextOpenAt;}
});
test('the second inbound renews the deadline and moves the account to the priority window',()=>{
 let now=Date.parse('2026-12-15T20:00:00-03:00');const p=new Policy({clock:()=>now,random:()=>0.999999});p.opened();p.checked({ready:true,pending:false});
 assert(p.incoming(now,'a'));assert.equal(p.snapshot().emptyStreak,0);assert(p.snapshot().hotUntil>=now+89*minute);
 now+=24*minute;assert.equal(p.checked({ready:true,pending:false}).close,false);
 assert(p.incoming(now,'b'));const renewed=p.snapshot().hotUntil;assert.equal(p.incoming(now,'b'),false);
 now+=25*minute;assert.equal(p.checked({ready:true,pending:false}).close,false);
 now=renewed;const r=p.checked({ready:true,pending:false});assert(r.close);assert(r.nextOpenAt>=now+15*minute&&r.nextOpenAt<=now+30*minute);
});
test('ordinary hot floor survives a restart and work interruption, without redrawing on a replay',()=>{
 for(const [r,minutes] of [[0,35],[1,45]]){
  let now=5000000;
  const p=new Policy({clock:()=>now,random:()=>r});
  assert(p.incoming(now,'chat'));
  const floor=now+minutes*minute;
  assert.equal(p.snapshot().hotMinUntil,floor);
  now+=minute;assert.equal(p.incoming(now-minute,'chat'),false);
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
