'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {Policy}=require('./virtusSchedulePolicy');
const M=60000,at=s=>Date.parse('2026-12-21T'+s+'-03:00');
test('business rests stay at 8–16 minutes through every empty streak; unconfirmed reads never close',()=>{
 for(const edge of [0,1]){
  let now=at('08:00:00');const p=new Policy({clock:()=>now,random:()=>edge});
  assert.equal(p.checked({ready:false}).close,false);
  for(let visit=0;visit<5;visit++){
   p.opened();const r=p.checked({ready:true});
   assert.equal(r.close,true);assert.equal(r.nextOpenAt-now,(edge?16:8)*M);now=r.nextOpenAt;
  }
 }
});
test('overnight rest is recalculated once at 06h, with independent 5–15 minute jitter',()=>{
 for(const edge of [0,1]){
  let now=at('05:50:00'),draws=0;
  const p=new Policy({clock:()=>now,random:()=>{draws++;return edge},state:{version:1,phase:'rest',lastCheckAt:now,nextOpenAt:at('09:00:00')}});
  assert.equal(p.snapshot().nextOpenAt,at('09:00:00'));
  now=at('06:00:00');const due=p.snapshot().nextOpenAt;assert.equal(due,now+(edge?15:5)*M);
  p.mayOpen();p.serialize();assert.equal(draws,1);
  now=due;assert.equal(p.mayOpen(),true);
 }
});
test('a late first poll after dawn opens an overdue overnight rest now instead of another long delay',()=>{
 const now=at('08:30:00'),p=new Policy({clock:()=>now,random:()=>1,state:{version:1,phase:'rest',lastCheckAt:at('05:00:00'),nextOpenAt:at('10:00:00')}});
 assert.equal(p.mayOpen(),true);assert.equal(p.snapshot().nextOpenAt,now);
});
test('freshly detected old message starts 45–60 minute hot session and a replay does not extend it',()=>{
 for(const edge of [0,1]){
  let now=at('09:00:00');const p=new Policy({clock:()=>now,random:()=>edge});
  assert.equal(p.incoming(now-90*M,'thread','one'),true);
  assert.equal(p.snapshot().hotUntil,now+(edge?60:45)*M);
  const saved=p.serialize();now+=M;
  const restored=new Policy({state:saved,clock:()=>now,random:()=>edge});
  assert.equal(restored.incoming(now-91*M,'thread','one'),false);
  assert.equal(restored.snapshot().hotUntil,saved.hotUntil);
  assert.equal(restored.checked({ready:true}).close,false);
  assert.equal(restored.interaction(now),true);
  assert.equal(restored.snapshot().hotUntil,now+(edge?60:45)*M);
  now=restored.snapshot().hotUntil;assert.equal(restored.checked({ready:true}).close,true);
 }
});
test('pending, busy, future, old nighttime frames and expired messages never create a false healthy empty visit',()=>{
 const now=at('03:00:00'),p=new Policy({clock:()=>now,random:()=>0});p.opened();
 assert.equal(p.checked({ready:true,pending:true}).close,false);
 assert.equal(p.checked({ready:true,busy:true}).close,false);
 assert.equal(p.incoming(now+10000,'future'),false);
 assert.equal(p.incoming(now-31*M,'old'),false);
 assert.equal(p.incoming(now-1440*M,'expired'),false);
 assert.equal(p.hotActive(),false);
});
