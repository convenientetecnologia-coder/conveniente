'use strict';const test=require('node:test'),assert=require('node:assert/strict');const {create}=require('./virtusProxySession');
test('quiet complete document is not reloaded or marked synchronized without new network',async()=>{
 const {session,calls,page}=await operationalFixture({reconnectWaitMs:0});let reloads=0,actions=0;
 page.setOfflineMode=async()=>{};page.reload=async()=>reloads++;
 page.evaluate=async fn=>fn.name==='inspectDocument'?{ready:true,reason:'ready'}:{error:false,online:true};
 await assert.rejects(session.run('observe',async()=>actions++),/reconnect_not_confirmed/);
 assert.equal(reloads,0);assert.equal(actions,0);assert.equal(session.snapshot().lastCheckedAt,0);assert.equal(calls.at(-1),'release');await session.close();
});
test('final read opens target under its healthy chair without waiting for an unrelated passive reconnect event',async()=>{
 const {session,calls,page}=await operationalFixture({reconnectWaitMs:60000});let action=0;
 page.setOfflineMode=async()=>{};page.waitForFunction=async()=>{throw Error('passive_document_wait_should_not_run')};
 const out=await session.run('reply',async()=>{action++;return {ok:true,readConfirmed:true}},{readOnly:true});
 assert.equal(action,1);assert.equal(out.readConfirmed,true);assert.equal(calls.at(-1),'release');await session.close();
});
test('Proxy Não não provisiona nem abre canal',async()=>{let touched=false;assert.equal(await create({nome:'fixture',dependencies:{config:{virtus:{proxyEnabled:false}},cp2:{ensureConfig:()=>{touched=true}}}}),null);assert.equal(touched,false)});
test('Proxy Sim exige capacidade anunciada antes de criar comutador',async()=>{let opened=false;class Client{async capabilities(){return {virtusTurns:false}}}await assert.rejects(create({nome:'fixture',dependencies:{allowPilot:true,config:{virtus:{proxyEnabled:true}},cp2:{ensureConfig:async()=>{},readConfig:()=>({})},Client,rails:{createDirectSwitch:()=>{opened=true}}}}),/transport_not_ready/);assert.equal(opened,false)});
test('session usa requireProxy e só conecta durante turno concedido',async()=>{const calls=[];const rail={listen:async()=>12345,close:async()=>{},flip:h=>calls.push(h?'online':'offline'),trafficSnapshot:()=>({})};class Client{async capabilities(){return {virtusTurns:true}}}const session=await create({nome:'fixture',dependencies:{allowPilot:true,config:{virtus:{proxyEnabled:true}},Client,cp2:{ensureConfig:async()=>{},readConfig:()=>({}),begin:async opts=>{assert.equal(opts.purpose,'virtus');return {hop:{port:1},snapshot:()=>({healthy:true}),close:async()=>calls.push('released')}}},rails:{createDirectSwitch:opts=>{assert.equal(opts.requireProxy,true);return rail},proveThroughRail:async()=>'{"ip":"fixture"}',readExit:p=>p}}});assert.deepEqual(calls,[]);const events={};const page={url:()=> 'https://www.facebook.com/messages',on:(name,fn)=>events[name]=fn,setOfflineMode:async offline=>{if(!offline)session.noteNetwork()},waitForFunction:async()=>{}};session.attach({pages:async()=>[page],on:()=>{},once:()=>{}});await session.run('observe',async()=>calls.push('collect'));assert.deepEqual(calls,['online','collect','offline','released']);await session.turn.close()});
async function operationalFixture(observerDependencies={}){
 const calls=[],rail={listen:async()=>1,close:async()=>{},flip:h=>calls.push(h?'connect':'disconnect'),trafficSnapshot:()=>({directUp:0,directDown:0})};class Client{async capabilities(){return {virtusTurns:true}}}
 const session=await create({nome:'test',dependencies:{onTrace:async()=>{},deliveryLedger:{accountBlocked:()=>false},...observerDependencies,allowPilot:true,confirmationTimeoutMs:20,config:{virtus:{proxyEnabled:true}},Client,cp2:{ensureConfig:async()=>{},readConfig:()=>({}),begin:async()=>({hop:{port:1},snapshot:()=>({healthy:true}),possibleSideEffect:async()=>calls.push('mark'),confirm:()=>calls.push('confirmed'),close:async()=>calls.push('release')})},rails:{createDirectSwitch:()=>rail,proveThroughRail:async()=>'{"ip":"fixture"}',readExit:x=>x}}});
 const page={url:()=> 'https://www.facebook.com/messages',on:()=>{},setOfflineMode:async offline=>{if(!offline)session.noteNetwork()},waitForFunction:async()=>{}};session.attach({pages:async()=>[page],on:()=>{},once:()=>{},isConnected:()=>true});return {session,calls,page};
}

test('post-publication inbox visit sends the CT reply on the already held work chair, without another admission',async()=>{
 let now=Date.now(),session,reply;const start=now,marks=[];
 const fixture=await operationalFixture({clock:()=>now,visitSleep:async ms=>{now+=ms;if(now-start>=5000&&!reply)reply=session.run('reply',async()=>{await session.beforeSend({threadKey:'client',text:'Answer'});session.recordOutgoing({threadKey:'client',text:'Answer',messageId:'ack',messageAt:Date.now()});await session.confirmSend();return {ok:true}})}});
 session=fixture.session;let acquired=0,closed=0;
 const lease={operationId:'work',hop:{port:2},snapshot:()=>({healthy:true}),possibleSideEffect:async stage=>marks.push(stage),confirm:async stage=>marks.push('confirmed:'+stage),close:async()=>closed++};
 session.setPostPublishResume(async()=>{session.noteIncoming(now,'client');session.noteInbox({ok:true,state:'marketplace_ready'})});
 const work=await session.openAccountWork(async()=>{acquired++;return lease});
 const result=await session.visitWithinAccountWork();assert.equal(result.ok,true);assert.ok(reply);await reply;
 assert.equal(acquired,1);assert.equal(fixture.calls.filter(x=>x==='connect').length,1);assert.equal(fixture.calls.includes('release'),false);assert.equal(closed,0);assert.deepEqual(marks,['virtus','confirmed:virtus']);
 await work.close();assert.equal(session.snapshot().state,'offline');assert.equal(closed,0);await lease.close();await session.close();
});

test('a long visit starts its next passive interval after releasing the chair',async()=>{
 let now=Date.now(),tick;const {session,calls}=await operationalFixture({clock:()=>now,random:()=>0,setObserverInterval:fn=>{tick=fn;return {unref(){}}},clearObserverInterval(){}});
 session.noteIncoming(now,'recent');session.noteInbox({ok:true,state:'marketplace_ready'});
 await session.run('engaged',async()=>{now+=180000;return {ok:true}});
 session.performVisit=async()=>({ok:true});session.startObserver();
 await tick();assert.equal(calls.filter(x=>x==='connect').length,1);
 now+=59999;await tick();assert.equal(calls.filter(x=>x==='connect').length,1);
 now++;await tick();assert.equal(calls.filter(x=>x==='connect').length,2);
 await session.close();
});

test('cadenced background reads defer without requesting a chair; ready replies and final collection bypass the pause',async()=>{
 let now=Date.now();const {session,calls}=await operationalFixture({clock:()=>now,random:()=>0});
 session.noteIncoming(now,'recent');session.noteInbox({ok:true,state:'marketplace_ready'});
 await session.run('engaged',async()=>({ok:true}));let reads=0;
 const out=await session.run('observe',async()=>{reads++;return {ok:true}},{cadenced:true});
 assert.equal(out.deferred,true);assert.ok(out.retryAt>=now+60000);assert.equal(reads,0);
 await session.run('reply',async()=>({ok:true}));await session.run('reply',async()=>({ok:true}),{readOnly:true,priority:true});
 assert.equal(calls.filter(x=>x==='connect').length,3);await session.close();
});

test('a background read queued during a visit rechecks the pause after that visit releases its chair',async()=>{
 let now=Date.now(),entered,finish,reads=0;const inside=new Promise(r=>entered=r),gate=new Promise(r=>finish=r);
 const {session,calls}=await operationalFixture({clock:()=>now,random:()=>0});session.noteIncoming(now,'customer');session.noteInbox({ok:true,state:'marketplace_ready'});
 const active=session.run('engaged',async()=>{entered();await gate;return {ok:true}});await inside;
 const queued=session.run('observe',async()=>{reads++;return {ok:true}},{cadenced:true});await new Promise(setImmediate);finish();await active;const result=await queued;
 assert.equal(result.deferred,true);assert.equal(reads,0);assert.equal(calls.filter(x=>x==='connect').length,1);assert.equal(calls.filter(x=>x==='release').length,1);assert.ok(result.retryAt>=now+60000);assert.equal(session.snapshot().lastInbox.ok,true);await session.close();
});

test('a known exhausted PIN does not obtain another reply chair every ten seconds and can be rechecked later',async()=>{
 let now=Date.now();const {session,calls}=await operationalFixture({clock:()=>now});
 session.noteInbox({ok:false,state:'blocked',health:'pin',reason:'pin_attempts_exhausted'});
 let actions=0;for(let i=0;i<20;i++){const out=await session.run('reply',async()=>{actions++;return {ok:true}});assert.equal(out.deferred,true);assert.equal(out.error,'delta_runtime_not_ready');now+=10000;}
 assert.equal(actions,0);assert.equal(calls.includes('connect'),false);
 now+=300000;await session.run('reply',async()=>{actions++;return {ok:true}});assert.equal(actions,1);
 session.noteInbox({ok:true,state:'marketplace_ready'});await session.run('reply',async()=>{actions++;return {ok:true}});assert.equal(actions,2);await session.close();
});

test('a CT answer after the old fifteen-second window is sent on the same chair and confirmed before release',async()=>{
 let now=Date.now(),reply,session;const f=await operationalFixture({clock:()=>now,visitSleep:async ms=>{
  now+=ms;
  if(now-start>=25000&&!reply)reply=session.run('reply',async()=>{await session.beforeSend({threadKey:'customer',text:'Answer'});session.recordOutgoing({threadKey:'customer',text:'Answer',messageId:'confirmed-answer',messageAt:Date.now()});await session.confirmSend();return {ok:true}});
 }});session=f.session;const start=now;
 session.noteIncoming(now,'customer');
 await session.run('engaged',()=>session.performVisit({prepareInbox:async()=>({ok:true,state:'marketplace_ready'})}));
 assert.equal((await reply).ok,true);assert.equal(f.calls.filter(x=>x==='connect').length,1);assert.equal(f.calls.filter(x=>x==='release').length,1);assert.ok(f.calls.indexOf('confirmed')<f.calls.indexOf('release'));await session.close();
});

test('a CT that does not answer cannot retain a passive chair indefinitely',async()=>{
 let now=Date.now();const {session,calls}=await operationalFixture({clock:()=>now,visitSleep:async ms=>{now+=ms}});const start=now;session.noteIncoming(now,'customer');
 await session.run('engaged',()=>session.performVisit({prepareInbox:async()=>({ok:true,state:'marketplace_ready'})}));
 assert.equal(now-start,180000);assert.equal(calls.at(-1),'release');assert.equal(calls.includes('confirmed'),false);await session.close();
});

test('a CT response taking 115 seconds still uses the original observation chair',async()=>{
 let now=Date.now(),reply,session;const start=now;
 const f=await operationalFixture({clock:()=>now,visitSleep:async ms=>{now+=ms;if(now-start>=115000&&!reply)reply=session.run('reply',async()=>({ok:true}));}});session=f.session;session.noteIncoming(now,'customer');
 await session.run('engaged',()=>session.performVisit({prepareInbox:async()=>({ok:true,state:'marketplace_ready'})}));
 assert.ok(reply,'the original visit must remain available while the CT generates this measured response');await reply;assert.equal(f.calls.filter(x=>x==='connect').length,1);assert.equal(f.calls.filter(x=>x==='release').length,1);await session.close();
});

test('retained auxiliary read hands a ready CT reply through the real runtime FIFO without concurrent DOM or another chair',async()=>{
 const fs=require('node:fs'),vm=require('node:vm'),source=fs.readFileSync(require.resolve('./virtusDelta'),'utf8');
 const a=source.indexOf('function createSerialQueue(opts)'),b=source.indexOf('\nasync function loadCookies(',a),make=vm.runInNewContext('('+source.slice(a,b)+')',{Date,Promise,Error});
 const x=source.indexOf("  const enqueue=(fn,intent='observe',options={})=>"),y=source.indexOf('\n',x),wrap=vm.runInNewContext('(serialQueue,proxySession)=>{'+source.slice(x,y)+';return enqueue}',{});
 let now=Date.now(),enqueue,reply;const start=now,order=[];
 const {session,calls}=await operationalFixture({clock:()=>now,visitSleep:async ms=>{now+=ms;if(now-start>=45000&&!reply)reply=enqueue(async()=>{order.push('reply');return {ok:true}},'reply');}});
 enqueue=wrap(make(),session);session.noteInbox({ok:true,state:'marketplace_ready'});
 await enqueue(async()=>{order.push('read');session.noteIncoming(now,'customer');return {ok:true}},'observe',{retainForReply:true});
 assert.ok(reply,'the read must wait for its CT handoff');await reply;assert.deepEqual(order,['read','reply']);assert.equal(calls.filter(x=>x==='connect').length,1);assert.equal(calls.filter(x=>x==='release').length,1);await session.close();
});

test('a reply queued during the auxiliary DOM read runs only after that read, on its existing chair',async()=>{
 const fs=require('node:fs'),vm=require('node:vm'),source=fs.readFileSync(require.resolve('./virtusDelta'),'utf8');
 const a=source.indexOf('function createSerialQueue(opts)'),b=source.indexOf('\nasync function loadCookies(',a),make=vm.runInNewContext('('+source.slice(a,b)+')',{Date,Promise,Error});
 const x=source.indexOf("  const enqueue=(fn,intent='observe',options={})=>"),y=source.indexOf('\n',x),wrap=vm.runInNewContext('(serialQueue,proxySession)=>{'+source.slice(x,y)+';return enqueue}',{});
 let now=Date.now(),entered,finish;const inside=new Promise(r=>entered=r),gate=new Promise(r=>finish=r),order=[];
 const {session,calls}=await operationalFixture({clock:()=>now,visitSleep:async ms=>{now+=ms}}),enqueue=wrap(make(),session);session.noteInbox({ok:true,state:'marketplace_ready'});
 const read=enqueue(async()=>{order.push('read_start');entered();await gate;order.push('read_end');return {ok:true}},'observe',{retainForReply:true});await inside;
 const reply=enqueue(async()=>{order.push('reply');await session.beforeSend({threadKey:'t',text:'answer'});session.recordOutgoing({threadKey:'t',text:'answer',messageId:'live-id',messageAt:Date.now()});await session.confirmSend();return {ok:true}},'reply');
 await new Promise(setImmediate);assert.deepEqual(order,['read_start']);finish();await Promise.all([read,reply]);assert.deepEqual(order,['read_start','read_end','reply']);assert.equal(calls.filter(x=>x==='connect').length,1);assert.equal(calls.filter(x=>x==='release').length,1);await session.close();
});

test('an expired reply waiting for the end of an auxiliary read is rejected before touching the DOM',async()=>{
 let now=Date.now(),entered,finish,acted=false;const inside=new Promise(r=>entered=r),gate=new Promise(r=>finish=r),abort=new AbortController();
 const {session,calls}=await operationalFixture({clock:()=>now,visitSleep:async ms=>{now+=ms}});session.noteInbox({ok:true,state:'marketplace_ready'});
 const read=session.run('observe',async()=>{entered();await gate;return {ok:true}},{retainForReply:true});await inside;
 const reply=session.run('reply',async()=>{acted=true},{signal:abort.signal});const rejected=assert.rejects(reply,/expired/);abort.abort(Error('expired'));finish();await Promise.all([read,rejected]);assert.equal(acted,false);assert.equal(calls.filter(x=>x==='connect').length,1);await session.close();
});

test('an incomplete visit retries after one minute instead of inheriting a long cold interval',async()=>{
 let now=Date.now(),tick;const {session,calls}=await operationalFixture({clock:()=>now,random:()=>0,setObserverInterval:fn=>{tick=fn;return {unref(){}}},clearObserverInterval(){}});
 const acquire=session.turn.acquire;session.turn.acquire=async opts=>{const lease=await acquire(opts);return {...lease,snapshot:()=>({healthy:true,rotation:{coldIntervalMs:900000}})}};
 session.noteInbox({ok:false,state:'incomplete'});await session.run('warm',async()=>({ok:false,state:'incomplete'}));
 session.performVisit=async()=>({ok:true});session.startObserver();now+=60000;await tick();assert.equal(calls.filter(x=>x==='connect').length,2);await session.close();
});

test('a freshly verified startup inbox counts toward the first passive visit interval',async()=>{
 let tick,runs=0;const {session}=await operationalFixture({setObserverInterval:fn=>{tick=fn;return {unref(){}}},clearObserverInterval(){}});
 session.noteInbox({ok:true,state:'marketplace_ready'});session.run=async()=>{runs++};
 session.startObserver();await tick();assert.equal(runs,0);assert.equal(session.snapshot().observer.skipReason,'revisit_interval');await session.close();
});

test('an unverified startup is still repaired immediately after observer registration',async()=>{
 let tick;const intents=[];const {session}=await operationalFixture({setObserverInterval:fn=>{tick=fn;return {unref(){}}},clearObserverInterval(){}});
 session.noteInbox({ok:false,state:'incomplete',reason:'startup_loading'});session.run=async intent=>{intents.push(intent)};
 session.startObserver();await tick();assert.deepEqual(intents,['warm']);await session.close();
});

test('queued work repairs a reconciled inbox on its own chair when the passive observer is busy',async()=>{
 const {session,calls}=await operationalFixture({setObserverInterval:()=>({unref(){}}),clearObserverInterval(){}});let prepared=0,worked=0;
 session.noteInbox({ok:false,state:'incomplete',reason:'transport_reconciled_requires_inbox_check'});
 session.startObserver({canObserve:()=>false,prepareInbox:async()=>{assert.equal(session.snapshot().state,'online');prepared++;return {ok:true,state:'marketplace_ready'}}});
 await session.run('observe',async()=>{assert.equal(session.snapshot().lastInbox.ok,true);worked++;return {ok:true}});
 assert.equal(prepared,1);assert.equal(worked,1);assert.equal(calls.filter(x=>x==='connect').length,1);assert.equal(calls.filter(x=>x==='release').length,1);await session.close();
});

test('queued reply cannot proceed past an incomplete inbox and retries validation on the next chair',async()=>{
 const {session}=await operationalFixture({setObserverInterval:()=>({unref(){}}),clearObserverInterval(){}});let prepared=0,worked=0;
 session.noteInbox({ok:false,state:'incomplete',reason:'transport_reconciled_requires_inbox_check'});
 session.startObserver({canObserve:()=>false,prepareInbox:async()=>{prepared++;return prepared===1?{ok:false,state:'incomplete',reason:'document_loading'}:{ok:true,state:'marketplace_ready'}}});
 const action=async()=>{worked++;return {ok:true}};
 assert.equal((await session.run('reply',action)).reason,'document_loading');assert.equal(worked,0);assert.equal(session.snapshot().lastInbox.ok,false);
 assert.equal((await session.run('reply',action)).ok,true);assert.equal(prepared,2);assert.equal(worked,1);assert.equal(session.snapshot().lastInbox.ok,true);await session.close();
});

test('healthy inbox does not add another preparation to queued work',async()=>{
 const {session,page}=await operationalFixture({setObserverInterval:()=>({unref(){}}),clearObserverInterval(){}});
 page.evaluate=async fn=>fn.name==='inspectDocument'?{ready:true,reason:'ready'}:{error:false,online:true};
 session.noteInbox({ok:true,state:'marketplace_ready'});session.startObserver({canObserve:()=>false,prepareInbox:async()=>assert.fail('healthy inbox repeated')});
 assert.equal(await session.run('observe',async()=>true),true);assert.equal(await session.run('reply',async()=>true),true);await session.close();
});

test('a busy runtime repairing its unverified inbox requests warm admission without changing the action',async()=>{
 for(const intent of ['observe','engaged']) {
  const {session}=await operationalFixture({setObserverInterval:()=>({unref(){}}),clearObserverInterval(){}});
  const acquire=session.turn.acquire,intents=[];session.turn.acquire=options=>{intents.push(options.intent);return acquire(options)};
  session.noteInbox({ok:false,state:'incomplete',reason:'transport_reconciled_requires_inbox_check'});
  session.startObserver({canObserve:()=>false,prepareInbox:async()=>({ok:true,state:'marketplace_ready'})});
  let ran=0;assert.equal(await session.run(intent,async()=>{ran++;return 'collected'}),'collected');
  assert.deepEqual(intents,['warm']);assert.equal(ran,1);assert.equal(session.snapshot().lastInbox.ok,true);await session.close();
 }
});

test('repair priority does not promote replies or an account with an actual restriction',async()=>{
 const {session}=await operationalFixture();const acquire=session.turn.acquire,intents=[];
 session.turn.acquire=options=>{intents.push(options.intent);return acquire(options)};
 session.noteInbox({ok:false,state:'incomplete'});await session.run('reply',async()=>true);
 session.noteInbox({ok:false,state:'blocked',health:'login'});await session.run('observe',async()=>true);
 session.noteInbox({ok:true,state:'marketplace_ready'});await session.run('engaged',async()=>true);
 assert.deepEqual(intents,['reply','observe','engaged']);await session.close();
});

test('a ready reply repairs a broken live document despite an older successful inbox check',async()=>{
 const {session,page,calls}=await operationalFixture({setObserverInterval:()=>({unref(){}}),clearObserverInterval(){}});
 let prepared=0,replied=0;
 page.evaluate=async fn=>fn.name==='inspectDocument'?{ready:false,reason:'messages_loading'}:{error:false,online:true};
 session.noteInbox({ok:true,state:'marketplace_ready'});
 session.startObserver({canObserve:()=>false,prepareInbox:async()=>{
  assert.equal(session.snapshot().state,'online');assert.equal(session.snapshot().lastInbox.ok,false);
  prepared++;return {ok:true,state:'marketplace_ready'};
 }});
 try{
  await session.run('reply',async()=>{assert.equal(prepared,1);assert.equal(session.snapshot().lastInbox.ok,true);replied++;return {ok:true}});
  assert.equal(replied,1);assert.equal(calls.filter(x=>x==='connect').length,1);assert.equal(calls.filter(x=>x==='release').length,1);
 }finally{await session.close()}
});
test('a reply does not send or retain old inbox success if live document repair remains incomplete',async()=>{
 const {session,page,calls}=await operationalFixture({setObserverInterval:()=>({unref(){}}),clearObserverInterval(){}});let replied=0;
 page.evaluate=async fn=>fn.name==='inspectDocument'?{ready:false,reason:'messages_shell_incomplete'}:{error:false,online:true};
 session.noteInbox({ok:true,state:'marketplace_ready'});
 session.startObserver({canObserve:()=>false,prepareInbox:async()=>({ok:false,state:'incomplete',reason:'repair_not_ready'})});
 try{
  const out=await session.run('reply',async()=>{replied++;return {ok:true}});
  assert.equal(out.ok,false);assert.equal(replied,0);assert.equal(session.snapshot().lastInbox.ok,false);
  assert.equal(calls.filter(x=>x==='release').length,1);assert.equal(calls.includes('mark'),false);
 }finally{await session.close()}
});
test('human queued cancellation releases the request and a new visit still works',async()=>{
 const {session,calls}=await operationalFixture();
 const original=session.turn.acquire;let requested;
 const queued=new Promise(r=>requested=r);
 session.turn.acquire=({signal})=>new Promise((resolve,reject)=>{requested();signal.addEventListener('abort',()=>reject(signal.reason),{once:true})});
 const pending=session.enterHuman();pending.catch(()=>{});await queued;
 await session.leaveHuman();await assert.rejects(pending,/virtus_human_canceled/);
 assert.equal(session.snapshot().humanHeld,false);assert.equal(calls.includes('connect'),false);
 session.turn.acquire=original;assert.equal(await session.run('observe',async()=>true),true);await session.close();
});
test('borrowed account chair checks the inbox without acquiring or releasing the parent lease',async()=>{
 const {session,calls}=await operationalFixture({setObserverInterval:()=>({unref(){}}),clearObserverInterval(){}});
 let acquired=0;session.turn.acquire=async()=>{acquired++;throw Error('unexpected-new-chair')};
 session.startObserver({prepareInbox:async()=>{session.noteNetwork();return {ok:true,state:'marketplace_ready'}}});
 const lease={accountId:'test',operationId:'shared-parent',hop:{port:1},snapshot:()=>({healthy:true}),close:async()=>{}};
 assert.equal((await session.visitOnLease(lease)).ok,true);assert.equal(acquired,0);assert.equal(calls.includes('release'),false);
 await assert.rejects(session.visitOnLease({...lease,accountId:'different'}),/identity_invalid/);await session.close();
});

test('Robe resumes its stopped runtime and handles a reply on the borrowed posting chair',async()=>{
 let now=Date.now(),reply,session;const f=await operationalFixture({clock:()=>now,visitSleep:async ms=>{now+=ms;if(!reply)reply=session.run('reply',async()=>{await session.beforeSend({threadKey:'customer',text:'Answer'});session.recordOutgoing({threadKey:'customer',text:'Answer',messageId:'shared-answer',messageAt:Date.now()});await session.confirmSend();return {ok:true}});}});session=f.session;
 const old=session.startObserver();session.stopObserver(old);session.finishBoot();
 let started=0,acquired=0;session.turn.acquire=async()=>{acquired++;throw Error('unexpected-new-chair')};
 session.setPostPublishResume(()=>session.withRuntimeStartup(async()=>{started++;assert.equal(session.snapshot().state,'online');session.noteIncoming(now,'customer');session.noteInbox({ok:true,state:'marketplace_ready'});session.startObserver({prepareInbox:async()=>assert.fail('startup already prepared this inbox')});return {stop(){}};}));
 const lease={accountId:'test',operationId:'posting-parent',hop:{port:1},snapshot:()=>({healthy:true}),possibleSideEffect:async()=>f.calls.push('mark'),confirm:async()=>f.calls.push('confirmed'),close:async()=>{}};
 try{assert.equal((await session.visitOnLease(lease)).ok,true);assert.equal((await reply).ok,true);assert.equal(started,1);assert.equal(acquired,0);assert.equal(session.snapshot().lastReplyTiming.operationId,'posting-parent');assert.equal(f.calls.filter(x=>x==='connect').length,1);assert.equal(f.calls.filter(x=>x==='confirmed').length,1);assert.equal(f.calls.includes('release'),false);}finally{await session.close()}
});

test('passive observer queued behind a long visit rechecks its full visit interval before admission',async()=>{
 let now=Date.now(),tick,entered,finish;const inside=new Promise(r=>entered=r),gate=new Promise(r=>finish=r);
 const {session,calls}=await operationalFixture({clock:()=>now,random:()=>0,visitSleep:async ms=>{now+=ms},setObserverInterval:fn=>{tick=fn;return {unref(){}}},clearObserverInterval(){}});
 session.noteInbox({ok:true,state:'marketplace_ready'});session.startObserver();now+=60000;
 const active=session.run('warm',async()=>{entered();await gate;return {ok:true}});await inside;const queued=tick();await new Promise(setImmediate);finish();await active;await queued;
 assert.equal(calls.filter(x=>x==='connect').length,1);assert.equal(session.snapshot().lastTurn.intent,'warm');await session.close();
});

test('failed borrowed runtime startup never records a successful visit or falls back to a new chair',async()=>{
 const {session,calls}=await operationalFixture();session.finishBoot();session.setPostPublishResume(()=>session.withRuntimeStartup(async()=>{throw Error('inbox_not_ready')}));
 session.turn.acquire=async()=>assert.fail('a new chair cannot fix this shared startup');
 const lease={accountId:'test',operationId:'posting-parent',hop:{port:1},snapshot:()=>({healthy:true}),close:async()=>{}};
 try{await assert.rejects(session.visitOnLease(lease),/inbox_not_ready/);assert.equal(session.snapshot().lastCheckedAt,0);assert.equal(session.snapshot().lastTurn.outcome,'failed');assert.equal(calls.includes('release'),false);}finally{await session.close()}
});

test('worker registers Robe resume only for the same stopped controller and preserves the new runner',async()=>{
 const fs=require('node:fs'),vm=require('node:vm'),s=fs.readFileSync(require.resolve('./worker'),'utf8'),a=s.indexOf('async function pauseVirtusForRobe(ctrl)'),b=s.indexOf('\n/**',a);
 let resume,starts=0;const old={stop(){}},next={stop(){}},browser={_robeActiveFor:'test',__ctVirtusProxy:{setPostPublishResume:fn=>resume=fn}},ctrl={virtus:old,browser,virtusEpoch:9},controllers=new Map([['test',ctrl]]);
 const pause=vm.runInNewContext('('+s.slice(a,b)+')',{controllers,autoMode:{},_stopVirtusRunnerMaybePromise:async runner=>runner===old,startVirtusByEngine:(br,n,_mode,cfg)=>{assert.equal(br,browser);assert.equal(n,'test');assert.equal(cfg.epoch,9);starts++;return Promise.resolve(next)}});
 assert.equal(await pause(ctrl),true);assert.equal(ctrl.virtus,null);assert.equal(await resume(),next);assert.equal(starts,1);assert.equal(await ctrl.virtus,next);
 ctrl.virtus=null;controllers.set('test',{});assert.equal(await resume(),null);assert.equal(starts,1);
});
test('startup never confirms an incomplete inbox; a ready DOM completes the warm visit',async()=>{
 for(const ok of [false,true]){const {session}=await operationalFixture({onTrace:async()=>{}});await session.boot();session.noteInbox({ok,state:ok?'marketplace_ready':'incomplete'});session.finishBoot();await session.turn.tail;assert.equal(session.snapshot().lastCheckedAt>0,ok);assert.equal(session.snapshot().lastTurn.outcome,ok?'action_completed':'incomplete');await session.close()}
});
test('incomplete startup uses opening priority instead of the cold visit queue',async()=>{
 let tick;const intents=[];const {session}=await operationalFixture({revisitMs:0,onTrace:async()=>{},setObserverInterval:fn=>{tick=fn;return {unref(){}}},clearObserverInterval(){}});
 session.run=async(intent,action)=>{intents.push(intent);return action()};
 session.noteInbox({ok:false,state:'incomplete',reason:'document_loading'});
 session.startObserver({prepareInbox:async()=>({ok:false,state:'incomplete',reason:'document_loading'})});await tick();assert.deepEqual(intents,['warm']);
 session.noteInbox({ok:false,state:'blocked',health:'login'});await tick();assert.deepEqual(intents,['warm','observe']);await session.close();
});

test('canceling an observation before its chair arrives preserves prior inbox evidence without inventing readiness',async()=>{
 for(const evidence of [null,{ok:true,state:'marketplace_ready'},{ok:false,state:'incomplete',reason:'document_loading'}]){
  let tick;const {session}=await operationalFixture({revisitMs:0,setObserverInterval:fn=>{tick=fn;return {unref(){}}},clearObserverInterval(){}});
  if(evidence)session.noteInbox(evidence);const before=session.snapshot().lastInbox;
  session.run=async()=>{throw Error('virtus_observation_superseded_by_human')};session.startObserver();await tick();
  assert.deepEqual(session.snapshot().lastInbox,before);await session.close();
 }
});
test('humano aguarda cadeira e a devolve somente ao retomar',async()=>{const {session,calls}=await operationalFixture();await session.enterHuman();assert.equal(session.snapshot().humanHeld,true);assert.equal(calls.includes('release'),false);await session.leaveHuman();assert.equal(calls.at(-1),'release');assert.equal(session.snapshot().humanHeld,false);await session.close()});
test('composer vazio não confirma: exige eco com mensagem e conversa correspondentes',async()=>{const {session,calls}=await operationalFixture();await session.run('reply',async()=>{await session.beforeSend({threadKey:'thread',text:'Resposta de teste'});session.recordOutgoing({threadKey:'wrong',text:'Resposta de teste',messageId:'wrong',messageAt:Date.now()});session.recordOutgoing({threadKey:'thread',text:'outro texto',messageId:'wrong',messageAt:Date.now()});session.recordOutgoing({threadKey:'thread',text:'Resposta de teste',messageId:'server-id',messageAt:Date.now()});assert.equal((await session.confirmSend()).messageId,'server-id')});assert.equal(calls.filter(x=>x==='mark').length,1);assert.equal(calls.filter(x=>x==='confirmed').length,1);await session.close()});
test('eco histórico ou sem id não aprova envio nem repete ação',async()=>{const {session,calls}=await operationalFixture();await assert.rejects(session.run('reply',async()=>{await session.beforeSend({threadKey:'t',text:'olá'});session.recordOutgoing({threadKey:'t',text:'olá',messageId:'historical',messageAt:Date.now()-60000});session.recordOutgoing({threadKey:'t',text:'olá',messageAt:Date.now()});await session.confirmSend()}),/server_ack_unconfirmed/);assert.equal(calls.includes('confirmed'),false);assert.equal(calls.filter(x=>x==='mark').length,1);assert.equal(calls.at(-1),'release');await session.close()});

test('piloto persistente habilita somente a conta escolhida com configuração global desligada',async()=>{
 let probes=0;class Client{async capabilities(){probes++;return {virtusTurns:false}}}
 const dependencies={pilot:{version:1,enabled:true,accountId:'mario-fixture'},config:{virtus:{proxyEnabled:false}},cp2:{ensureConfig:async()=>{},readConfig:()=>({})},Client};
 assert.equal(await create({nome:'outra-conta',dependencies}),null);assert.equal(probes,0);
 await assert.rejects(create({nome:'mario-fixture',dependencies}),/transport_not_ready/);assert.equal(probes,1);
});

test('Proxy Sim global aceita outras contas sem a antiga trava do piloto',async()=>{class Client{async capabilities(){return {virtusTurns:false}}}await assert.rejects(create({nome:'outra-conta',dependencies:{pilot:null,config:{virtus:{proxyEnabled:true}},cp2:{ensureConfig:async()=>{},readConfig:()=>({})},Client}}),/transport_not_ready/)});

test('novo runtime substitui callbacks do observador sem duplicar timer e stop antigo não cancela o novo',async()=>{
 const ticks=[];let clears=0,oldCalls=0,newCalls=0;
 const {session}=await operationalFixture({revisitMs:0,setObserverInterval:fn=>{ticks.push(fn);return {unref(){}}},clearObserverInterval:()=>clears++});
 session.run=async(_intent,fn)=>fn();
 const old=session.startObserver({canObserve:()=>false,prepareInbox:async()=>{oldCalls++;throw Error('old')}});
 await ticks[0]();assert.equal(oldCalls,0);
 const current=session.startObserver({canObserve:()=>true,prepareInbox:async()=>{newCalls++;throw Error('expected_fixture_abort')}});
 assert.equal(ticks.length,1);await ticks[0]();assert.equal(newCalls,1);assert.equal(oldCalls,0);
 session.stopObserver(old);assert.equal(clears,0);await ticks[0]();assert.equal(newCalls,2);
 session.stopObserver(current);assert.equal(clears,1);
 session.startObserver({canObserve:()=>false});assert.equal(ticks.length,2);await session.close();
});

test('resposta pronta durante observação aproveita a cadeira ativa com confirmação correlacionada',async()=>{
 const ticks=[];const {session,calls}=await operationalFixture({setObserverInterval:fn=>{ticks.push(fn);return {unref(){}}},clearObserverInterval:()=>{}});
 let entered,release;const inside=new Promise(r=>entered=r),gate=new Promise(r=>release=r);
 session.startObserver({prepareInbox:async()=>{entered();await gate;return {ok:true,state:'marketplace_ready'}}});
 const tick=ticks[0]();await inside;
 const reply=session.run('reply',async()=>{await session.beforeSend({threadKey:'burst',text:'Resposta pronta'});session.recordOutgoing({threadKey:'burst',text:'Resposta pronta',messageId:'server-burst',messageAt:Date.now()});await session.confirmSend();return {ok:true}});
 release();assert.equal((await reply).ok,true);await tick;assert.equal(calls.filter(x=>x==='connect').length,1);assert.equal(calls.filter(x=>x==='confirmed').length,1);assert.equal(calls.filter(x=>x==='release').length,1);await session.close();
});
test('ready reply supersedes an ungranted passive visit without touching its browser',async()=>{
 for(const intent of ['observe','engaged']){
  const {session,calls}=await operationalFixture();const acquire=session.turn.acquire;
  let entered,passiveAction=false,replyAction=false,passiveAborted=false;
  const waiting=new Promise(resolve=>entered=resolve),cleanup=new AbortController();
  session.turn.acquire=opts=>['warm','observe','engaged'].includes(opts.intent)?new Promise((resolve,reject)=>{
   opts.signal.addEventListener('abort',()=>{passiveAborted=true;reject(opts.signal.reason)},{once:true});entered();
  }):acquire(opts);
  const passive=session.run(intent,async()=>{passiveAction=true},{signal:cleanup.signal});
  const passiveOutcome=passive.catch(error=>error);
  try{
   await waiting;assert.equal(calls.includes('connect'),false);
   const reply=session.run('reply',async()=>{replyAction=true;return {ok:true}});
   reply.catch(()=>{});
   await new Promise(setImmediate);
   assert.equal(passiveAborted,true,'reply must cancel the visit still waiting for a chair');
   assert.equal((await reply).ok,true);assert.match((await passiveOutcome).message,/superseded/);
   assert.equal(passiveAction,false);assert.equal(replyAction,true);
   assert.equal(calls.filter(x=>x==='connect').length,1);assert.equal(calls.filter(x=>x==='release').length,1);
  }finally{cleanup.abort();await passiveOutcome;await session.close()}
 }
});
test('ready reply does not cancel another reply waiting for its chair',async()=>{
 const {session,calls}=await operationalFixture();const acquire=session.turn.acquire;let grant,aborted=false;
 session.turn.acquire=opts=>new Promise(resolve=>{opts.signal.addEventListener('abort',()=>aborted=true,{once:true});grant=()=>resolve(acquire(opts))});
 const first=session.run('reply',async()=>1);await new Promise(setImmediate);
 const second=session.run('reply',async()=>2);await new Promise(setImmediate);
 assert.equal(aborted,false);session.turn.acquire=acquire;grant();
 assert.deepEqual(await Promise.all([first,second]),[1,2]);assert.equal(calls.filter(x=>x==='release').length,2);await session.close();
});
test('prazo humano devolve cadeira sem retomar automação por conta própria',async()=>{const {session,calls}=await operationalFixture({humanLeaseMs:20});await session.enterHuman();await new Promise(r=>setTimeout(r,50));assert.equal(session.snapshot().humanHeld,false);assert.equal(calls.filter(x=>x==='release').length,1);await session.close()});

test('latência de resposta só é calculada com mensagem recebida da mesma conversa',async()=>{const {session}=await operationalFixture();session.noteIncoming(Date.now()-5000,'timed-thread');await session.run('reply',async()=>{await session.beforeSend({threadKey:'timed-thread',text:'Resposta'});session.recordOutgoing({threadKey:'timed-thread',text:'Resposta',messageId:'timed-server',messageAt:Date.now()});await session.confirmSend()});assert.ok(session.snapshot().lastReplyTiming.customerToConfirmationMs>=5000);await session.run('reply',async()=>{await session.beforeSend({threadKey:'other-thread',text:'Outra'});session.recordOutgoing({threadKey:'other-thread',text:'Outra',messageId:'other-server',messageAt:Date.now()});await session.confirmSend()});assert.equal(session.snapshot().lastReplyTiming.customerToConfirmationMs,null);await session.close()});

test('fechar conta enquanto aguarda cadeira impede ativação tardia',async()=>{let wanted=false,proved=0;class Client{async capabilities(){return {virtusTurns:true}}}const rail={listen:async()=>1,flip(){},close:async()=>{},trafficSnapshot:()=>({})};const session=await create({nome:'cancelled-fixture',dependencies:{allowPilot:true,isReady:async()=>wanted,config:{virtus:{proxyEnabled:true}},Client,cp2:{ensureConfig:async()=>{},readConfig:()=>({}),begin:async opts=>{if(!await opts.isReady())throw Error('operation_context_lost');throw Error('unexpected_activation')}},rails:{createDirectSwitch:()=>rail,proveThroughRail:async()=>{proved++;return '{}'},readExit:p=>p}}});await assert.rejects(session.boot(),/context_lost/);assert.equal(proved,0);await session.close()});

test('ACK perdido persiste pendência e impede segundo efeito após recriar sessão',async()=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),real=require('./virtusDeliveryLedger'),root=fs.mkdtempSync(path.join(os.tmpdir(),'session-delivery-'));
 const deliveryLedger={begin:row=>real.begin({...row,root}),confirm:(row,proof)=>real.confirm(row,proof,{root})};
 let first,second;try{
  first=await operationalFixture({deliveryLedger});
  await assert.rejects(first.session.run('reply',async()=>{await first.session.beforeSend({threadKey:'thread',text:'resposta',clientMessageId:'logical-reply'});await first.session.confirmSend()}),/server_ack_unconfirmed/);
  await first.session.close();second=await operationalFixture({deliveryLedger});
  await assert.rejects(second.session.run('reply',()=>second.session.beforeSend({threadKey:'thread',text:'resposta',clientMessageId:'logical-reply'})),/reconciliation_required/);
  assert.equal(first.calls.filter(x=>x==='mark').length,1);assert.equal(second.calls.includes('mark'),false);assert.equal(second.calls.includes('confirmed'),false);
 }finally{await first?.session.close();await second?.session.close();fs.rmSync(root,{recursive:true,force:true})}
});

test('pendência isola mensagem antiga sem impedir resposta nova da mesma conta',async()=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),real=require('./virtusDeliveryLedger'),root=fs.mkdtempSync(path.join(os.tmpdir(),'legacy-delivery-'));let f;
 try{real.defer({nome:'test',client_message_id:'legacy',thread_key:'thread',texto_resposta:'answer'},'legacy_unknown',{root});const deliveryLedger={accountBlocked:name=>real.accountBlocked(name,{root}),begin:row=>real.begin({...row,root}),confirm:(row,proof)=>real.confirm(row,proof,{root}),markUncertain:row=>real.markUncertain(row,{root})};f=await operationalFixture({deliveryLedger});await assert.rejects(f.session.run('reply',()=>f.session.beforeSend({threadKey:'thread',text:'answer',clientMessageId:'legacy'})),/reconciliation_required/);assert.equal(f.calls.includes('mark'),false);await f.session.run('reply',async()=>{await f.session.beforeSend({threadKey:'thread',text:'new answer',clientMessageId:'new'});f.session.recordOutgoing({threadKey:'thread',text:'new answer',messageId:'server-new',messageAt:Date.now()});await f.session.confirmSend()});assert.equal(f.calls.filter(c=>c==='mark').length,1);assert.equal(real.read('test','legacy',{root}).state,'reconciliation_required');assert.equal(real.read('test','new',{root}).state,'confirmed')}finally{await f?.session.close();fs.rmSync(root,{recursive:true,force:true})}
});

test('falha de transporte preserva navegador offline enquanto aguarda prova de encerramento',async()=>{
 let safetyTick,closed=0,cleared=0,session;const rail={listen:async()=>1,close:async()=>{},flip(){},trafficSnapshot:()=>({})};class Client{async capabilities(){return {virtusTurns:true}}}
 session=await create({nome:'startup-failure',dependencies:{allowPilot:true,config:{virtus:{proxyEnabled:true}},Client,deliveryLedger:{accountBlocked:()=>false},setClosedBrowserInterval:fn=>{safetyTick=fn;return {unref(){}}},clearClosedBrowserInterval:()=>cleared++,cp2:{ensureConfig:async()=>{},readConfig:()=>({}),begin:async()=>({hop:{port:1},snapshot:()=>({healthy:true}),close:async()=>{throw Error('cp2_release_unconfirmed')}})},rails:{createDirectSwitch:()=>rail,proveThroughRail:async()=>'{"ip":"fixture"}',readExit:x=>x}}});const page={url:()=> 'https://www.facebook.com/messages',on(){},setOfflineMode:async offline=>{if(!offline)session.noteNetwork()},waitForFunction:async()=>{}};session.attach({pages:async()=>[page],on(){},once(){},isConnected:()=>true,close:async()=>closed++});await assert.rejects(session.run('observe',async()=>({ok:true})),/release_unconfirmed/);assert.equal(session.snapshot().startupFinished,false);assert.equal(session.snapshot().observer.registered,false);await safetyTick();assert.equal(closed,0);assert.equal(cleared,0);assert.equal(session.snapshot().state,'blocked');await safetyTick();assert.equal(closed,0);await session.close();
});

test('runtime restart waits for a fresh chair before navigation and retains it through inbox preparation',async()=>{
 const {session,calls}=await operationalFixture();
 session.finishBoot();let grant;session.turn.acquire=()=>new Promise(resolve=>grant=resolve);
 let navigated=false,finish;const preparation=new Promise(resolve=>finish=resolve);
 const task=session.withRuntimeStartup(async()=>{navigated=true;await preparation;session.noteInbox({ok:true,state:'marketplace_ready'});return {stop(){}}});
 await new Promise(r=>setImmediate(r));assert.equal(navigated,false);assert.equal(calls.includes('release'),false);
 grant({operationId:'restart-chair',hop:{port:1},snapshot:()=>({healthy:true}),close:async()=>calls.push('release')});
 await new Promise(r=>setImmediate(r));assert.equal(navigated,true);assert.equal(calls.includes('release'),false);
 finish();const runner=await task;assert.equal(typeof runner.stop,'function');assert.equal(calls.at(-1),'release');assert.ok(session.snapshot().lastCheckedAt>0);await session.close();
});
test('first runtime startup reuses its bootstrap chair without deadlocking on a second request',async()=>{
 const {session,calls}=await operationalFixture();await session.boot();
 const runner=await session.withRuntimeStartup(async()=>{session.noteInbox({ok:true,state:'marketplace_ready'});session.finishBoot();return 'runtime'});
 assert.equal(runner,'runtime');await session.turn.tail;assert.equal(calls.filter(x=>x==='connect').length,1);assert.equal(calls.filter(x=>x==='release').length,1);await session.close();
});
test('runtime restart failure releases its chair and cannot retain stale inbox success',async()=>{
 const {session}=await operationalFixture();session.finishBoot();session.noteInbox({ok:true,state:'marketplace_ready'});
 await assert.rejects(session.withRuntimeStartup(async()=>{throw Error('navigation_failed')}),/navigation_failed/);
 assert.equal(session.snapshot().lastCheckedAt,0);assert.equal(session.snapshot().lastInbox,null);assert.equal(session.snapshot().state,'offline');await session.close();
});

test('startup outcome survives a later runtime restart and is not replaced by that visit status',async()=>{
 const {session}=await operationalFixture();await session.boot();session.noteInbox({ok:true,state:'marketplace_ready'});session.finishBoot();await session.turn.tail;
 const first=session.snapshot().bootstrapOutcome;assert.equal(first.ok,true);assert.ok(first.at>0);
 await session.withRuntimeStartup(async()=>{session.noteInbox({ok:false,state:'incomplete',reason:'later_navigation_failed'});return {stop(){}}});
 assert.deepEqual(session.snapshot().bootstrapOutcome,first);assert.equal(session.snapshot().lastInbox.ok,false);await session.close();
});
test('incomplete bootstrap is an explicit deferred result, never a ready result',async()=>{
 const {session}=await operationalFixture();await session.boot();session.noteInbox({ok:false,state:'incomplete',reason:'document_loading'});session.finishBoot();await session.turn.tail;
 assert.equal(session.snapshot().bootstrapOutcome.ok,false);assert.equal(session.snapshot().bootstrapOutcome.reason,'document_loading');await session.close();
});

test('real worker nurse startup does not nest a second turn inside runtime initialization',async()=>{
 const {session}=await operationalFixture();session.finishBoot();
 const fs=require('fs'),vm=require('vm'),source=fs.readFileSync(require.resolve('./worker'),'utf8');
 const a=source.indexOf('          const initialize=()=>startVirtusByEngine(ctrl.browser,nome,autoMode,'),b=source.indexOf('          ctrl.virtus=start;',a);assert.ok(a>0&&b>a);
 const start=vm.runInNewContext('(function(){'+source.slice(a,b)+'return start})()',{ctrl:{browser:{}},nome:'test',autoMode:{},proxySession:session,Promise,startVirtusByEngine:()=>session.withRuntimeStartup(async()=>{session.noteInbox({ok:true,state:'marketplace_ready'});return 'initialized'})});
 const result=await Promise.race([start,new Promise((_,reject)=>setTimeout(()=>reject(Error('nested_turn_deadlock')),1000))]);assert.equal(result,'initialized');assert.ok(session.snapshot().lastCheckedAt>0);await session.close();
});

test('finishBoot inside the initializer retains the original chair through its final asynchronous browser work',async()=>{
 const {session,calls}=await operationalFixture();await session.boot();let finish;
 const gate=new Promise(resolve=>finish=resolve),runner={stop(){}};
 const startup=session.withRuntimeStartup(async()=>{session.noteInbox({ok:true,state:'marketplace_ready'});session.finishBoot();await gate;assert.equal(session.snapshot().state,'online');assert.ok(session.turn.lease);return runner});
 await new Promise(setImmediate);assert.equal(session.snapshot().startupFinished,false);assert.equal(calls.includes('release'),false);
 finish();assert.equal(await startup,runner);await session.turn.tail;assert.equal(session.snapshot().startupFinished,true);assert.equal(calls.filter(c=>c==='release').length,1);await session.close();
});

test('overlapping first-start calls share one initializer and a failed initializer returns its chair as incomplete',async()=>{
 const {session,calls}=await operationalFixture();await session.boot();let finish,attempts=0;
 const gate=new Promise(resolve=>finish=resolve);const action=async()=>{attempts++;session.finishBoot();await gate;throw Error('initializer_failed')};
 const first=session.withRuntimeStartup(action),second=session.withRuntimeStartup(action);await new Promise(setImmediate);assert.equal(attempts,1);finish();
 await Promise.all([assert.rejects(first,/initializer_failed/),assert.rejects(second,/initializer_failed/)]);await session.turn.tail;
 assert.equal(session.snapshot().lastInbox.ok,false);assert.equal(session.snapshot().lastInbox.reason,'initializer_failed');assert.equal(session.snapshot().lastTurn.checkConfirmed,undefined);assert.equal(calls.filter(c=>c==='release').length,1);await session.close();
});

test('overlapping runtime restarts share one initializer and one chair after bootstrap has finished',async()=>{
 const {session,calls}=await operationalFixture();session.finishBoot();let finish,attempts=0;
 const gate=new Promise(resolve=>finish=resolve),runner={stop(){}};
 const action=async()=>{attempts++;await gate;session.noteInbox({ok:true,state:'marketplace_ready'});return runner};
 const first=session.withRuntimeStartup(action),second=session.withRuntimeStartup(action);
 await new Promise(setImmediate);assert.equal(attempts,1);finish();
 assert.equal(await first,runner);assert.equal(await second,runner);assert.equal(attempts,1);
 assert.equal(calls.filter(c=>c==='release').length,1);await session.close();
});

test('failed shared restart settles both callers and permits a later fresh initialization',async()=>{
 const {session,calls}=await operationalFixture();session.finishBoot();let attempts=0;
 const action=async()=>{attempts++;throw Error('restart_failed')};
 await Promise.all([assert.rejects(session.withRuntimeStartup(action),/restart_failed/),assert.rejects(session.withRuntimeStartup(action),/restart_failed/)]);
 assert.equal(attempts,1);assert.equal(session.snapshot().state,'offline');
 assert.equal(await session.withRuntimeStartup(async()=>{session.noteInbox({ok:true,state:'marketplace_ready'});return 'recovered'}),'recovered');
 assert.equal(calls.filter(c=>c==='release').length,2);await session.close();
});
