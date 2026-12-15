'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const {create}=require('./virtusDirectScheduler');
function fixture({ready=true,pending=false,busy=false,random=.9,closeFails=false}={}){
 let now=1000000,closes=0,navs=0,closed=false;const saved=new Map(),events=[],b=new EventEmitter();b.isConnected=()=>!closed;
 const api=create({clock:()=>now,random:()=>random,readState:n=>saved.get(n),saveState:(n,s)=>saved.set(n,s),setTimer:()=>({unref(){}}),clearTimer(){},onEvent:e=>events.push(e)});
 const handle=api.attach({nome:'account',browser:b,probe:async()=>({ready,pending}),isBusy:()=>busy,close:async()=>{closes++;if(closeFails)throw Error('unconfirmed');closed=true;b.emit('disconnected')},navigate:async()=>{navs++}});
 return {api,handle,events,saved,advance:ms=>now+=ms,now:()=>now,closes:()=>closes,navs:()=>navs};
}
test('a cold closure requires a verified settled inbox, survives restart, and runs only once',async()=>{
 const f=fixture();await f.handle.tick();assert.equal(f.closes(),0);f.advance(16000);await f.handle.tick();assert.equal(f.closes(),1);await f.handle.tick();assert.equal(f.closes(),1);assert.equal(f.saved.get('account').emptyStreak,1);
 const restarted=create({clock:f.now,readState:n=>f.saved.get(n),saveState(){}});assert.equal(restarted.mayOpen('account'),false);
});
test('loading, pending responses and busy work cannot be reported as a successful empty visit',async()=>{
 for(const opts of [{ready:false},{pending:true},{busy:true}]){const f=fixture(opts);await f.handle.tick();f.advance(20000);await f.handle.tick();assert.equal(f.closes(),0);assert.equal(f.api.snapshot('account').emptyStreak,0);}
});
test('an inbound during the cold settling period resets the streak and prevents closure',async()=>{
 const f=fixture();await f.handle.tick();f.advance(16000);f.api.incoming('account',f.now(),'thread');await f.handle.tick();assert.equal(f.closes(),0);assert.equal(f.api.snapshot('account').phase,'hot');
 f.advance(25*60000);await f.handle.tick();f.advance(16000);await f.handle.tick();assert.equal(f.closes(),0);
 f.advance(20*60000);await f.handle.tick();f.advance(16000);await f.handle.tick();assert.equal(f.closes(),1);assert.equal(f.api.snapshot('account').emptyStreak,1);
});
test('35 percent optional navigation is performed once and cannot close a loading inbox afterwards',async()=>{
 const f=fixture({random:.1});await f.handle.tick();f.advance(16000);await f.handle.tick();assert.equal(f.navs(),1);assert.equal(f.closes(),0);await f.handle.tick();f.advance(16000);await f.handle.tick();assert.equal(f.closes(),1);assert.equal(f.navs(),1);
});
test('a failed browser close rolls back empty streak and does not persist a false successful rest',async()=>{
 const f=fixture({closeFails:true});await f.handle.tick();f.advance(16000);await f.handle.tick();assert.equal(f.api.snapshot('account').emptyStreak,0);assert.equal(f.api.snapshot('account').nextOpenAt,0);assert(f.events.some(e=>e.event==='direct_virtus_close_unconfirmed'));
});
test('an inbound arriving during attempted closure cannot be erased by rollback',async()=>{
 let now=1000000,session;const b=new EventEmitter();b.isConnected=()=>true;
 const api=create({clock:()=>now,random:()=>.9,readState:()=>({}),saveState(){},setTimer:()=>({unref(){}}),clearTimer(){}});
 session=api.attach({nome:'account',browser:b,probe:async()=>({ready:true,pending:false}),close:async()=>{api.incoming('account',now,'new-thread');throw Error('incoming during close')}});
 await session.tick();now+=16000;await session.tick();assert.equal(api.snapshot('account').phase,'hot');assert.equal(api.snapshot('account').lastInboundAt,now);assert.equal(api.snapshot('account').emptyStreak,0);
});
