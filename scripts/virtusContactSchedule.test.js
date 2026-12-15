'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { Policy } = require('./virtusSchedulePolicy');
const { create } = require('./virtusDirectScheduler');
const minute = 60000, day = 1440 * minute;
const at = hm => Date.parse('2026-12-15T' + hm + ':00-03:00');

test('local São Paulo bands use exact endpoints, including the unconfigured 07h hour', () => {
  const dawn = [[30,55],[80,130],[140,210]], previous = [[15,30],[45,75],[90,140]];
  const business = [[10,22],[28,50],[55,85]], evening = [[15,30],[40,65],[75,115]];
  for (const [time, ranges] of Object.entries({
    '00:00':dawn, '06:59':dawn, '07:00':previous, '07:59':previous,
    '08:00':business, '19:59':business, '20:00':evening, '22:59':evening, '23:59':evening
  })) for (let streak=0;streak<4;streak++) for (const edge of [0,1]) {
    const now=at(time);
    const p=new Policy({clock:()=>now, random:()=>edge, state:{version:1,emptyStreak:streak}});
    p.opened();
    assert.equal(p.checked({ready:true}).nextOpenAt-now,ranges[Math.min(streak,2)][edge]*minute,time);
  }
});

test('two unique messages extend the actual hot window and cap cold visits during 08–22', () => {
  for (const edge of [0,1]) {
    let now=at('12:00');
    const p=new Policy({clock:()=>now,random:()=>edge});
    assert.ok(p.incoming(now,'thread','one'));
    assert.equal(p.snapshot().hotUntil-now,(edge?90:45)*minute);
    assert.ok(p.incoming(now,'thread','two'));
    assert.equal(p.snapshot().hotUntil-now,(edge?100:60)*minute);
    assert.equal(p.snapshot().inboundCount24h,2);
    const end=p.snapshot().hotUntil;
    now=end-1;
    assert.equal(p.hotActive(),true);
    assert.equal(p.checked({ready:true}).close,false);
    now=end;
    assert.equal(p.hotActive(),false);
    for (const delay of edge?[22,40,40]:[10,28,40]) {
      p.opened();
      assert.equal(p.checked({ready:true}).nextOpenAt-now, delay*minute);
      now=p.snapshot().nextOpenAt;
    }
  }
});

test('a priority window survives a restart, renews on a new message and still closes at the deadline',()=>{
  let now=at('13:00');
  const options={clock:()=>now, random:()=>0};
  const p=new Policy(options);
  p.incoming(now,'t','1');
  now+=minute;p.incoming(now,'t','2');
  now+=49*minute;
  const restored=new Policy({...options,state:p.serialize()});
  restored.opened();assert.ok(restored.hotActive());
  assert.equal(restored.incoming(now,'t','2'),false);
  restored.incoming(now,'t','3');
  assert.equal(restored.snapshot().hotUntil,now+60*minute);
  now+=60*minute;
  assert.ok(restored.checked({ready:true}).close);
});

test('priority ends at 23h and old received messages count without reopening a hot window', () => {
  for(const [time, max] of [['08:00',40],['19:59',40],['20:00',40],['22:59',40],['23:00',115],['01:00',210]]) {
    const now=at(time);
    const p=new Policy({clock:()=>now,random:()=>1,state:{version:1,emptyStreak:2}});
    for (const i of [91,92]) assert.equal(p.incoming(now-i*minute,'thread','id-'+i),false);
    assert.equal(p.snapshot().inboundCount24h,2);
    assert.equal(p.hotActive(),false);
    assert.equal(p.checked({ready:true}).nextOpenAt-now,max*minute);
  }
});

test('a rest scheduled before 08h cannot leave a priority account overdue all morning',()=>{
  const now=at('06:59');
  const p=new Policy({clock:()=>now,random:()=>1,state:{version:1,emptyStreak:2}});
  p.incoming(now-91*minute,'a');p.incoming(now-92*minute,'b');
  assert.equal(p.checked({ready:true}).nextOpenAt,at('08:40'));
});

test('pending inbox, future, legacy lastInboundAt, replays and messages at the 24h cutoff never inflate the count',()=>{
  let now=at('11:00');
  const p=new Policy({clock:()=>now,random:()=>0,state:{version:1,lastInboundAt:now-3*minute,inboundCount24h:9}});
  p.checked({ready:true,pending:true});p.checked({ready:true,pending:true});
  p.incoming(now-day,'t','expired');p.incoming(now+6000,'t','future');
  assert.equal(p.snapshot().inboundCount24h,0);
  assert.ok(p.incoming(now,'t','id'));
  now+=minute;
  assert.equal(p.incoming(now,'t','id'),false);
  assert.equal(p.snapshot().inboundCount24h,1);
  assert.ok(p.incoming(now,'t','id2'));
  now+=day-minute; assert.equal(p.snapshot().inboundCount24h,1);
  now+=minute; assert.equal(p.snapshot().inboundCount24h,0);
});

test('atomic schedule file survives restart, expires old rows, separates accounts and omits raw keys from disk and status',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'ct-inbox-test-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  let now=at('22:59');
  const start=()=>create({root,clock:()=>now,random:()=>0});
  let scheduler=start();
  scheduler.incoming('a',now-60*minute,'private-thread','private-code');
  scheduler.incoming('a',now,'private-thread','private-code-2');
  const file=path.join(root,'a','virtus_schedule.json');
  const raw=()=>fs.readFileSync(file,'utf8');
  assert.equal(JSON.parse(raw()).inboundCount24h,2);
  assert.doesNotMatch(raw(),/private/);
  scheduler=start();
  assert.equal(scheduler.incoming('a',now,'private-thread','private-code-2'),false);
  assert.equal(scheduler.snapshot('a').inboundCount24h,2);
  assert.equal(scheduler.snapshot('a').inboundEvents24h,undefined);
  assert.equal(scheduler.snapshot('b').inboundCount24h,0);
  now+=day-60*minute;
  assert.equal(scheduler.snapshot('a').inboundCount24h,1);
  assert.equal(JSON.parse(raw()).inboundCount24h,1);
  now+=60*minute;
  assert.equal(start().snapshot('a').inboundCount24h,0);
  assert.equal(JSON.parse(raw()).inboundCount24h,0);
});
