'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { SessionRhythm, normalize, validate, bandAt } = require('./virtusSessionRhythm');
const M = 60000;
const at = text => Date.parse('2026-12-21T' + text + '-03:00');
function fixture(config = {}, random = () => 0) {
  let now = at('09:00:00');
  const state = {};
  let current = { enabled: true, ...config };
  const rhythm = new SessionRhythm({ state, clock: () => now, random, config: () => current });
  return { rhythm, state, now: () => now, set: value => { now = value; }, advance: ms => { now += ms; }, configure: patch => { current = { ...current, ...patch }; } };
}
test('normal idle accounts stay open 20–40 minutes, rest 15–30, and do not redraw on polling', () => {
  for (const edge of [0, 1]) {
    let draws = 0;
    const f = fixture({}, () => { draws++; return edge; });
    f.rhythm.opened(f.now());
    assert.equal(f.state.sessionUntil - f.now(), (edge ? 40 : 20) * M);
    for (let i = 0; i < 10; i++) assert.equal(f.rhythm.shouldRest().close, false);
    assert.equal(draws, 1);
    f.set(f.state.sessionUntil);
    const decision = f.rhythm.shouldRest();
    assert.equal(decision.close, true);
    assert.equal(decision.nextOpenAt - f.now(), (edge ? 30 : 15) * M);
    f.advance(2 * M);
    f.rhythm.closed(decision);
    assert.equal(f.state.nextOpenAt - f.now(), (edge ? 30 : 15) * M, 'rest starts after the Chrome really closes');
  }
});
test('incoming extends only the individual account and never shortens an existing session', () => {
  const a = fixture(), b = fixture();
  a.rhythm.opened(a.now()); b.rhythm.opened(b.now());
  a.advance(19 * M); a.rhythm.interaction();
  assert.equal(a.state.sessionUntil, a.now() + 40 * M);
  assert.equal(b.state.sessionUntil, at('09:20:00'));
  const old = a.state.sessionUntil;
  a.configure({ hotMinMinutes: 5, hotMaxMinutes: 5 });
  a.rhythm.interaction();
  assert.equal(a.state.sessionUntil, old);
});
test('peak windows are disabled until configured, follow São Paulo time, and support crossing midnight', () => {
  const cfg = normalize({ enabled: true, peakEnabled: true, peakWindows: [{ start: '10:00', end: '12:00' }, { start: '22:00', end: '02:00' }] });
  for (const [time, expected] of [['09:59:59','normal'], ['10:00:00','peak'], ['11:59:59','peak'], ['12:00:00','normal'], ['22:59:59','peak'], ['23:00:00','night'], ['01:00:00','night']]) assert.equal(bandAt(at(time), cfg), expected, time);
  assert.equal(bandAt(at('10:00:00'), normalize({ enabled: true })), 'normal');
});
test('entering a peak extends the live session once; leaving it does not trigger a close/reopen', () => {
  let draws = 0;
  const f = fixture({ peakEnabled: true, peakWindows: [{ start: '09:10', end: '10:10' }] }, () => { draws++; return 0; });
  f.rhythm.opened(f.now());
  f.advance(10 * M);
  assert.equal(f.rhythm.shouldRest().close, false);
  assert.equal(f.state.sessionUntil, f.now() + 40 * M);
  const until = f.state.sessionUntil, used = draws;
  f.rhythm.shouldRest(); f.rhythm.shouldRest();
  assert.equal(draws, used); assert.equal(f.state.sessionUntil, until);
});
test('night suppresses openings; morning independently jitters reopening and a late tick catches up', () => {
  const f = fixture({nightEnabled:false});
  f.set(at('23:15:00'));
  assert.equal(f.rhythm.mayOpen(), false);
  assert.equal(f.state.nextOpenAt, Date.parse('2026-12-22T06:00:00-03:00'));
  f.set(Date.parse('2026-12-22T06:00:00-03:00'));
  assert.equal(f.rhythm.mayOpen(), true);
  f.set(Date.parse('2026-12-22T08:00:00-03:00'));
  f.state.nextOpenAt = f.now() + 5 * 60 * M;
  f.state.phase = 'rest';
  assert.equal(f.rhythm.mayOpen(), false);
  assert(f.state.nextOpenAt <= f.now() + 30 * M, 'legacy long rest cannot survive migration');
});
test('a restored live session keeps its deadline, while a new actual browser gets one new opening draw', () => {
  let draws = 0;
  const f = fixture({}, () => { draws++; return 0; });
  f.rhythm.opened(f.now());
  f.advance(5 * M);
  f.rhythm.opened(at('09:00:00'));
  assert.equal(draws, 1); assert.equal(f.state.sessionUntil, at('09:20:00'));
  f.rhythm.opened(f.now());
  assert.equal(draws, 2); assert.equal(f.state.sessionUntil, at('09:25:00'));
});
test('invalid booleans, times, bounds and reversed ranges are rejected before normalization', () => {
  for (const bad of [{ enabled:'true' }, { openMinMinutes:0 }, { openMaxMinutes:19 }, { restMinMinutes:31 }, { peakWindows:[{start:'bad',end:'12:00'}] }, { workStart:'23:00',workEnd:'23:00' }, { unknownKey:1 }]) assert(validate(bad).length > 0, JSON.stringify(bad));
  assert.deepEqual(validate({ enabled:true, openMinMinutes:20, openMaxMinutes:40, peakWindows:[] }), []);
});
test('confirmed post keeps the session open until the rest before the next eligible batch; pending work never uses this policy to interrupt UI', () => {
  const f=fixture(); f.rhythm.opened(f.now()); const postedAt=f.now()+10*M, robeAt=postedAt+220*M;
  f.set(postedAt+150*M);
  assert.equal(f.rhythm.shouldRest({postedAt,robeAt}).close,false);
  f.set(robeAt-20*M);
  const decision=f.rhythm.shouldRest({postedAt,robeAt});
  assert.equal(decision.close,true);assert.equal(decision.nextOpenAt,robeAt);
  f.advance(M);f.rhythm.closed(decision);assert.equal(f.state.nextOpenAt,robeAt);
});
test('an active conversation wins over the planned rest; a nearly due post does not close and reopen',()=>{
  const f=fixture();f.rhythm.opened(f.now());const postedAt=f.now()+M,robeAt=postedAt+220*M;
  f.set(robeAt-20*M);f.rhythm.interaction();
  assert.equal(f.rhythm.shouldRest({postedAt,robeAt}).close,false);
  f.state.hotUntil=0;f.set(robeAt-5*M);
  assert.equal(f.rhythm.shouldRest({postedAt,robeAt}).reason,'robe_due_soon');
});
test('Robe due after hours cannot suppress independent Virtus checks, including the morning pass',()=>{
  const f=fixture();f.set(at('22:00:00'));f.rhythm.opened(f.now());
  const postedAt=f.now()+M,robeAt=Date.parse('2026-12-22T01:00:00-03:00');f.advance(40*M);
  assert.equal(f.rhythm.shouldRest({postedAt,robeAt}).close,true);
  f.state.phase='rest';f.state.nextOpenAt=Date.parse('2026-12-22T10:00:00-03:00');
  f.set(Date.parse('2026-12-22T06:00:00-03:00'));assert(f.rhythm.mayOpen());
});
test('a day-off cooldown never keeps Virtus closed or locks it open for a day',()=>{
  const f=fixture(); f.rhythm.opened(f.now());const postedAt=f.now()+M;
  f.advance(40*M);const r=f.rhythm.shouldRest({postedAt,robeAt:postedAt+1440*M});
  assert.equal(r.close,true);assert(r.nextOpenAt-f.now()<=30*M);
});

test('after a confirmed batch the cold account rests on its inbox schedule even with the next Robe hours away',()=>{
  for (const edge of [0, 1]) {
    const f=fixture({
      restAfterRobe:true, peakEnabled:true, peakWindows:[{start:'09:00',end:'20:00'}],
      peakOpenMinMinutes:15, peakOpenMaxMinutes:20, peakRestMinMinutes:8, peakRestMaxMinutes:12
    },()=>edge);
    f.rhythm.opened(f.now());
    f.advance(30*M);
    const postedAt=f.now(),robeAt=postedAt+250*M;
    assert.equal(f.rhythm.shouldRest({postedAt,robeAt}).reason,'post_batch_check');
    const until=f.state.postBatchUntil;
    assert.equal(until-postedAt,(edge?5:2)*M);
    f.advance(M);
    assert.equal(f.rhythm.shouldRest({postedAt,robeAt}).close,false);
    assert.equal(f.state.postBatchUntil,until);
    f.set(until);
    const decision=f.rhythm.shouldRest({postedAt,robeAt});
    assert.equal(decision.reason,'after_robe_rest');
    f.rhythm.closed(decision);
    assert.equal(f.state.nextOpenAt-f.now(),(edge?12:8)*M);
    f.set(f.state.nextOpenAt);
    f.rhythm.opened(f.now());
    assert.equal(f.rhythm.shouldRest({postedAt,robeAt}).reason,'session_active');
  }
});

test('a hot account keeps its deadline and a nearly due batch reuses the already open window',()=>{
  const f=fixture({restAfterRobe:true,afterRobeOpenMinMinutes:0,afterRobeOpenMaxMinutes:0,
    hotMinMinutes:30,hotMaxMinutes:45,keepOpenBeforeRobeMinutes:8});
  f.rhythm.opened(f.now());f.advance(30*M);
  const postedAt=f.now();
  f.rhythm.interaction();
  assert.equal(f.rhythm.shouldRest({postedAt,robeAt:f.now()+200*M}).reason,'hot_session');
  assert.equal(f.state.hotUntil,f.now()+30*M);
  f.advance(30*M);
  assert.equal(f.rhythm.shouldRest({postedAt,robeAt:f.now()+4*M}).reason,'robe_due_soon');
  assert.equal(f.rhythm.shouldRest({postedAt,robeAt:f.now()+200*M}).reason,'after_robe_rest');
});

test('a panel change shortens a live cold session and releases an old cooldown-linked rest',()=>{
  const f=fixture();
  f.rhythm.opened(f.now());f.advance(15*M);
  f.configure({openMinMinutes:10,openMaxMinutes:15,restAfterRobe:true});
  assert.equal(f.rhythm.shouldRest().reason,'session_elapsed');
  f.state.phase='rest';f.state.restKind='before_robe_rest';
  f.state.nextOpenAt=f.state.restRobeAt=f.now()+40*M;
  assert.equal(f.rhythm.mayOpen(),false);
  assert.equal(f.state.nextOpenAt-f.now(),15*M);
});
