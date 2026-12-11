'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto'),{Coordinator}=require('./indexCoordinator');
const job=(nome,purpose='virtus',intent='observe')=>({id:crypto.randomUUID(),nome,purpose,intent});
const wait=()=>new Promise(setImmediate);
test('a new reply is selected ahead of an hour-old posting queue',async()=>{
 let now=1000;const calls=[],b=new Coordinator({clock:()=>now,acquire:async o=>{calls.push(o.nome);return handle()}});
 const old=job('old','publish');b.enqueue(old,'w');now+=3600000;b.poll(old.id,'w');b.enqueue(job('reply','virtus','reply'),'w');await settled(b,2);assert.deepEqual(calls,['reply','old']);
});
test('a queued ordinary reply preempts an unassigned cold observation, without parallel acquisition',async()=>{
 let current=0,peak=0,first=true,now=1000;const calls=[],b=new Coordinator({clock:()=>now,acquire:async o=>{peak=Math.max(peak,++current);calls.push(o.nome);try{if(o.nome==='cold'&&first){first=false;o.onWait({state:'queued'});return await new Promise((resolve,reject)=>o.signal.addEventListener('abort',()=>reject(o.signal.reason),{once:true}))}return handle()}finally{current--}}});
 b.enqueue(job('cold'),'w');await wait();b.enqueue(job('reply','virtus','reply'),'w');await b.sweep();await settled(b,2);assert.deepEqual(calls,['cold','reply','cold']);assert.equal(peak,1);
});
test('queued cadastro keeps admission ahead of ordinary visits and posting',async()=>{
 let current=0,peak=0,attempts=0,grant;const calls=[],b=new Coordinator({acquire:async o=>{peak=Math.max(peak,++current);calls.push(o.nome);try{if(o.purpose==='provision'&&++attempts===1){o.onWait({state:'queued'});return await new Promise((resolve,reject)=>{grant=()=>resolve(handle());o.signal.addEventListener('abort',()=>reject(o.signal.reason),{once:true})})}return handle()}finally{current--}}});
 b.enqueue(job('register','provision'),'w');await wait();b.enqueue(job('post','publish'),'w');b.enqueue(job('visit'),'w');await b.sweep();assert.equal(b.acquiring.abort.signal.aborted,false);grant();await settled(b,3);
 assert.deepEqual(calls,['register','post','visit']);assert.equal(peak,1);
});
async function settled(b,count){for(let i=0;i<500;i++){if([...b.jobs.values()].filter(j=>['granted','failed','canceled','closed'].includes(j.state)).length>=count)return;await wait()}throw Error('broker did not settle')}
function handle(){let phase='active',confirmed=false,closed=false;return {operationId:crypto.randomUUID(),hop:{host:'127.0.0.1',port:41000},snapshot:()=>({healthy:!closed,phase,result:confirmed?'confirmed':'not_started'}),possibleSideEffect:async()=>{},confirm:async()=>{confirmed=true},close:async()=>{phase='release_requested';closed=true},reconcileClosed:async()=>phase==='closed',proof(){phase='closed'}}}

test('unfinished bootstrap opens before older already-ready runtime restarts, preserving reply and human priority',async()=>{
 let now=1000;const order=[],b=new Coordinator({clock:()=>now,openingPending:name=>name==='unopened',acquire:async options=>{order.push(options.nome);return handle()}});
 const old=job('already-ready','virtus','warm');b.enqueue(old,'w');now+=3600000;b.poll(old.id,'w');
 b.enqueue(job('post','publish'),'w');b.enqueue(job('unopened','virtus','warm'),'w');b.enqueue(job('reply','virtus','reply'),'w');b.enqueue(job('human','virtus','human'),'w');
 await settled(b,5);assert.deepEqual(order.slice(0,3),['human','reply','unopened']);assert.ok(order.indexOf('already-ready')>order.indexOf('unopened'));assert.equal(b.snapshot().active,5);
});

test('opening preference never interrupts an existing chair or a ready account on the same profile',async()=>{
 const order=[],b=new Coordinator({openingPending:()=>true,acquire:async options=>{order.push(options.nome);return handle()}}),first=job('a','virtus','warm');b.enqueue(first,'w');await settled(b,1);
 const original=b.jobs.get(first.id).handle;b.enqueue(job('a','virtus','warm'),'w');b.enqueue(job('b','virtus','warm'),'w');await settled(b,2);
 assert.deepEqual(order,['a','b']);assert.equal(original.snapshot().phase,'active');assert.equal(b.snapshot().queued,1);
});
test('human resume intent is prioritized before opening, provision and ordinary visits',async()=>{
 const order=[],b=new Coordinator({acquire:async options=>{order.push(options.nome);return handle()}});
 b.enqueue(job('cold','virtus','observe'),'w');b.enqueue(job('opening','virtus','warm'),'w');b.enqueue(job('signup','provision','observe'),'w');b.enqueue(job('reply','virtus','reply'),'w');b.enqueue(job('resume','virtus','human'),'w');
 await settled(b,5);assert.deepEqual(order.slice(0,3),['resume','signup','opening']);assert.ok(order.indexOf('reply')<order.indexOf('cold'));
});
test('Index serializes CT acquisition for all workers while allowing multiple active chairs',async()=>{
 let pending=0,peak=0;const b=new Coordinator({acquire:async options=>{peak=Math.max(peak,++pending);assert.equal(await options.isReady(),true);await wait();pending--;return handle()}});
 const rows=Array.from({length:105},(_,i)=>job('account-'+i));for(let i=0;i<rows.length;i++)b.enqueue(rows[i],'worker-'+i%8);
 await settled(b,105);assert.equal(peak,1);assert.equal(b.snapshot().active,105);assert.equal(b.snapshot().pendingCt,0);
 // Physical capacity remains the CT's responsibility; this fixture grants every request.
});
test('Index chooses cadastro before ready replies and preserves reply priority over cold work',async()=>{
 const order=[];let now=100000;const b=new Coordinator({clock:()=>now,acquire:async options=>{order.push(options.nome);return handle()}});
 b.enqueue(job('cold'),'w1');b.enqueue(job('signup','provision'),'w2');b.enqueue(job('reply','virtus','reply'),'w3');
 await settled(b,3);assert.deepEqual(order,['signup','reply','cold']);
 const aged=new Coordinator({clock:()=>now,acquire:async options=>{order.push(options.nome);return handle()}});
 const cold=job('old-cold');aged.enqueue(cold,'w1');now+=180000;aged.poll(cold.id,'w1');aged.enqueue(job('new-reply','virtus','reply'),'w2');await settled(aged,2);assert.deepEqual(order.slice(-2),['new-reply','old-cold']);
});
test('Index keeps the same account out of a second chair until CT proves prior closure',async()=>{
 const handles=[];const b=new Coordinator({acquire:async()=>{const h=handle();handles.push(h);return h}}),first=job('one'),next=job('one','virtus','reply');
 b.enqueue(first,'worker');await settled(b,1);b.enqueue(next,'worker');await wait();assert.equal(handles.length,1);
 await b.command(first.id,'worker','close');await b.sweep();assert.equal(b.jobs.get(next.id).state,'queued');
 handles[0].proof();await b.sweep();await settled(b,2);assert.equal(handles.length,2);
});
test('duplicate job, wrong worker and canceled queued task cannot create extra CT requests',async()=>{
 let calls=0;const b=new Coordinator({acquire:async()=>{calls++;return handle()}}),row=job('fixture');
 b.enqueue(row,'owner');b.enqueue(row,'owner');assert.throws(()=>b.poll(row.id,'other-worker'),/owner_mismatch/);await b.command(row.id,'owner','cancel');await wait();assert.equal(calls,0);
});
test('a failed worker releases only its own work and another worker remains healthy',async()=>{
 let live=true;const handles=[];const b=new Coordinator({acquire:async()=>{const h=handle();handles.push(h);return h}}),a=job('a'),other=job('b');
 b.enqueue(a,'w1',{alive:()=>live});b.enqueue(other,'w2');await settled(b,2);live=false;await b.sweep();
 assert.equal(b.jobs.get(a.id).state,'releasing');assert.equal(b.jobs.get(other.id).state,'granted');assert.equal((await b.command(a.id,'w1','status')).snapshot.healthy,false);
});
test('Index retries a lost release request rather than abandoning the chair',async()=>{
 const h=handle();let retries=0;h.close=async()=>{throw Error('network unavailable')};h.retryRelease=async()=>{retries++;h.proof()};const b=new Coordinator({acquire:async()=>h}),row=job('fixture');
 b.enqueue(row,'w');await settled(b,1);await assert.rejects(b.command(row.id,'w','close'),/network unavailable/);await b.sweep();assert.equal(retries,1);assert.equal(b.jobs.get(row.id).state,'closed');
});
test('a cancellation racing a grant still returns the chair and keeps closure owned by Index',async()=>{
 let granted;const h=handle(),b=new Coordinator({acquire:()=>new Promise(r=>granted=r)}),row=job('fixture');
 b.enqueue(row,'w');await wait();await b.command(row.id,'w','cancel');granted(h);await wait();await wait();
 assert.equal(b.jobs.get(row.id).state,'releasing');h.proof();await b.sweep();assert.equal(b.jobs.get(row.id).state,'closed');assert.equal(b.activeAccounts.has('fixture'),false);
});
test('completed history cannot fill the queue and stop future work',async()=>{
 let now=1000;const b=new Coordinator({limit:3,clock:()=>now,acquire:async()=>handle()});
 for(let i=0;i<10;i++){const row=job('account-'+i);b.enqueue(row,'w');for(let n=0;n<20&&b.jobs.get(row.id)?.state!=='granted';n++)await wait();const h=b.jobs.get(row.id).handle;await b.command(row.id,'w','close');h.proof();await b.sweep();now++}
 assert.ok(b.jobs.size<=3);assert.equal(b.activeAccounts.size,0);
});

test('authoritative closure unblocks a human request even if repeating release would always throw',async()=>{
 let proof=false,retries=0;const h=handle();h.close=async()=>{throw Error('lost release')};h.retryRelease=async()=>{retries++;throw Error('terminal operation rejects release')};h.reconcileClosed=async()=>proof;
 const b=new Coordinator({acquire:async()=>h}),old=job('same','publish'),human=job('same','virtus','human');b.enqueue(old,'old-worker');await settled(b,1);b.enqueue(human,'new-worker');await assert.rejects(b.command(old.id,'old-worker','close'),/lost release/);proof=true;await b.sweep();await settled(b,2);assert.equal(retries,0);assert.equal(b.jobs.get(old.id).state,'closed');assert.equal(b.jobs.get(human.id).state,'granted');
});

test('an expired healthy-owner lease is closed and still requires CT closure before reuse',async()=>{
 let healthy=true,proof=false,closed=0;const h=handle();h.snapshot=()=>({healthy,phase:'active'});h.close=async()=>{closed++};h.reconcileClosed=async()=>proof;const b=new Coordinator({acquire:async()=>h}),a=job('expired','publish');b.enqueue(a,'live-worker');await settled(b,1);healthy=false;await b.sweep();assert.equal(closed,1);assert.equal(b.jobs.get(a.id).state,'releasing');proof=true;await b.sweep();assert.equal(b.jobs.get(a.id).state,'closed');
});

test('final read yields a pending ordinary acquisition but never interrupts an active chair',async()=>{
 let lowAttempts=0,urgentGranted=false;const b=new Coordinator({acquire:async o=>{if(o.nome==='low'&&++lowAttempts===1)return new Promise((resolve,reject)=>o.signal.addEventListener('abort',()=>reject(o.signal.reason),{once:true}));if(o.nome==='final')urgentGranted=true;else assert.equal(urgentGranted,true);return handle()}});
 const low=job('low');b.enqueue(low,'worker');await wait();const final={...job('final','virtus','reply'),urgent:true};b.enqueue(final,'worker');await settled(b,2);assert.equal(b.jobs.get(low.id).state,'granted');assert.equal(b.jobs.get(final.id).state,'granted');assert.equal(lowAttempts,2);
 const first=b.jobs.get(low.id).handle;const other={...job('next','virtus','reply'),urgent:true};b.enqueue(other,'worker');await settled(b,3);assert.equal(first.snapshot().phase,'active');
});

test('silent acquisition is canceled and requeued only after cleanup, without parallel admission',async()=>{
 let now=1000,first=true,cleanup,active=0,peak=0;const events=[];
 const b=new Coordinator({clock:()=>now,stallMs:100,audit:r=>events.push(r),acquire:async o=>{peak=Math.max(peak,++active);try{if(o.nome==='stalled'&&first){first=false;return await new Promise((resolve,reject)=>{o.signal.addEventListener('abort',()=>{cleanup=()=>reject(o.signal.reason)},{once:true})})}return handle()}finally{active--}}});
 const a=job('stalled'),other=job('next');b.enqueue(a,'w');await wait();b.enqueue(other,'w');now+=101;await b.sweep();
 assert.equal(b.acquiring.id,a.id);assert.equal(b.jobs.get(other.id).state,'queued');assert.equal(active,1);assert.equal(typeof cleanup,'function');
 cleanup();await settled(b,2);assert.equal(peak,1);assert.equal(b.jobs.get(a.id).state,'granted');assert.equal(events.filter(r=>r.event==='proxy_index_acquisition_stalled').length,1);
});

test('regular CT queue reports preserve a long healthy wait and never interrupt an active chair',async()=>{
 let now=1000,options,grant;const b=new Coordinator({clock:()=>now,stallMs:100,acquire:o=>{options=o;return new Promise(resolve=>grant=resolve)}}),row=job('queued');b.enqueue(row,'w');await wait();
 for(let i=0;i<10;i++){now+=80;options.onWait({state:'queued'});await b.sweep();assert.equal(options.signal.aborted,false)}
 grant(handle());await settled(b,1);now+=1000;b.poll(row.id,'w');await b.sweep();assert.equal(b.jobs.get(row.id).state,'granted');assert.equal(options.signal.aborted,false);
});

test('a queued posting request yields to one ready Virtus visit without parallel admission or losing its original age',async()=>{
 let now=1000,publishAttempts=0,pending=0,peak=0;const calls=[],events=[];
 const b=new Coordinator({clock:()=>now,queuedYieldMs:100,audit:r=>events.push(r),acquire:async o=>{peak=Math.max(peak,++pending);calls.push(o.nome);try{if(o.purpose==='publish'&&++publishAttempts===1){o.onWait({state:'queued'});return await new Promise((resolve,reject)=>o.signal.addEventListener('abort',()=>reject(o.signal.reason),{once:true}))}return handle()}finally{pending--}}});
 const posting=job('posting','publish');b.enqueue(posting,'w');await wait();now+=10;const visit=job('inbox');b.enqueue(visit,'w');now+=101;await b.sweep();await settled(b,2);
 assert.deepEqual(calls,['posting','inbox','posting']);assert.equal(peak,1);assert.equal(b.jobs.get(posting.id).at,1000);assert.equal(events.filter(x=>x.event==='proxy_index_queued_yield').length,1);
});

test('posting already using a chair is never interrupted by a waiting visit',async()=>{
 let closed=0;const h=handle();h.close=async()=>{closed++};let now=1000;const b=new Coordinator({clock:()=>now,queuedYieldMs:10,acquire:async()=>h}),p=job('posting','publish');b.enqueue(p,'w');await settled(b,1);now+=100;b.enqueue(job('inbox'),'w');await b.sweep();await settled(b,2);assert.equal(closed,0);assert.equal(b.jobs.get(p.id).state,'granted');
});

test('a queued posting request keeps its place when there is no eligible Virtus work',async()=>{
 let now=1000,options,grant;const b=new Coordinator({clock:()=>now,queuedYieldMs:10,acquire:o=>{options=o;o.onWait({state:'queued'});return new Promise(r=>grant=r)}}),p=job('posting','publish');b.enqueue(p,'w');await wait();now+=100;await b.sweep();assert.equal(options.signal.aborted,false);grant(handle());await settled(b,1);
});

test('aged secondary work cannot overtake either Virtus or publication',async()=>{
 let now=1000;const calls=[],b=new Coordinator({clock:()=>now,acquire:async o=>{calls.push(o.nome);return handle()}});
 const secondary=['id','renew'].map(purpose=>job(purpose,purpose));
 for(const row of secondary)b.enqueue(row,'w');now+=86400000;for(const row of secondary)b.poll(row.id,'w');
 b.enqueue(job('visit'),'w');b.enqueue(job('posting','publish'),'w');await settled(b,4);
 assert.ok(calls.slice(0,2).includes('posting'));assert.ok(calls.slice(0,2).includes('visit'));
});

test('a posting request yields at most once, then keeps its place despite new replies',async()=>{
 let now=1000,attempts=0,grant;const calls=[],b=new Coordinator({clock:()=>now,queuedYieldMs:10,acquire:async o=>{
  calls.push(o.nome);if(o.purpose==='publish'){attempts++;o.onWait({state:'queued'});return new Promise((resolve,reject)=>{grant=()=>resolve(handle());o.signal.addEventListener('abort',()=>reject(o.signal.reason),{once:true})})}return handle();
 }});
 b.enqueue(job('posting','publish'),'w');await wait();b.enqueue(job('first','virtus','reply'),'w');await b.sweep();
 for(let n=0;n<100&&attempts<2;n++)await wait();assert.equal(attempts,2);
 b.enqueue(job('second','virtus','reply'),'w');now+=100;await b.sweep();assert.equal(b.acquiring.abort.signal.aborted,false);
 grant();await settled(b,3);assert.deepEqual(calls,['posting','first','posting','second']);
});

test('primary arrival never cancels secondary work that already owns a chair',async()=>{
 let closes=0;const h=handle();h.close=async()=>{closes++};const b=new Coordinator({acquire:async()=>h});
 const registration=job('register','provision');b.enqueue(registration,'w');await settled(b,1);
 b.enqueue(job('reply','virtus','reply'),'w');b.enqueue(job('post','publish'),'w');await b.sweep();await settled(b,3);
 assert.equal(closes,0);assert.equal(b.jobs.get(registration.id).state,'granted');
});

test('a slow release cannot prevent the separate silent-admission watchdog from running',async()=>{
 let now=1000,unhealthy=false,finishClose,signal,firstAttempt=true;const h=handle();h.snapshot=()=>({healthy:!unhealthy,phase:'active'});h.close=()=>new Promise(r=>finishClose=r);
 const b=new Coordinator({clock:()=>now,stallMs:100,acquire:async o=>{if(o.nome==='active')return h;if(firstAttempt){firstAttempt=false;signal=o.signal;return new Promise((resolve,reject)=>o.signal.addEventListener('abort',()=>reject(o.signal.reason),{once:true}))}return handle()}});
 b.enqueue(job('active'),'w');await settled(b,1);unhealthy=true;const sweeping=b.sweep();await wait();b.enqueue(job('silent'),'w');await wait();now+=101;await b.sweep();assert.equal(signal.aborted,true);finishClose();await sweeping;await wait();
});

test('cadastro preempts ungranted automatic work, one CT request at a time',async()=>{
 for(const [purpose,intent,urgent] of [['virtus','observe',false],['publish','observe',false],['virtus','reply',false],['virtus','reply',true]]){
  let first=true,pending=0,peak=0;const calls=[],b=new Coordinator({acquire:async o=>{peak=Math.max(peak,++pending);calls.push(o.nome);try{if(o.nome==='regular'&&first){first=false;o.onWait({state:'queued'});return await new Promise((resolve,reject)=>o.signal.addEventListener('abort',()=>reject(o.signal.reason),{once:true}))}return handle()}finally{pending--}}});
  b.enqueue({...job('regular',purpose,intent),urgent},'w');await wait();b.enqueue(job('register','provision'),'w');await b.sweep();await settled(b,2);assert.deepEqual(calls,['regular','register','regular']);assert.equal(peak,1);
 }
});

test('cadastro finishes admission despite continuous ordinary and urgent automatic replies',async()=>{
 let attempts=0,grant;const calls=[],b=new Coordinator({acquire:async o=>{calls.push(o.nome);if(o.purpose==='provision'){attempts++;o.onWait({state:'queued'});return new Promise((resolve,reject)=>{grant=()=>resolve(handle());o.signal.addEventListener('abort',()=>reject(o.signal.reason),{once:true})})}return handle()}});
 b.enqueue(job('register','provision'),'w');await wait();b.enqueue(job('first','virtus','reply'),'w');await b.sweep();assert.equal(attempts,1);
 b.enqueue({...job('second','virtus','reply'),urgent:true},'w');await b.sweep();assert.equal(b.acquiring.abort.signal.aborted,false);grant();await settled(b,3);assert.deepEqual(calls,['register','second','first']);
});

test('continuous replies cannot starve old inbox visits, browser openings or publishing in the Index queue',async()=>{
 let now=1000,pending=0,peak=0;const calls=[],b=new Coordinator({clock:()=>now,acquire:async o=>{peak=Math.max(peak,++pending);calls.push(o.nome);await wait();pending--;return handle()}});
 const old=[job('old-visit-1'),job('old-visit-2'),job('old-opening','virtus','warm'),job('old-post','publish')];
 for(const row of old)b.enqueue(row,'w');now+=3600000;for(const row of old)b.poll(row.id,'w');
 for(let n=0;n<20;n++)b.enqueue(job('reply-'+n,'virtus','reply'),'w');await settled(b,24);
 for(let n=0;n<old.length;n++)assert.ok(calls.indexOf(old[n].nome)<=n*3+2,JSON.stringify(calls));
 assert.equal(peak,1);assert.deepEqual(calls.filter(n=>n.startsWith('old-')),old.map(r=>r.nome));
});

test('an overdue protected visit keeps its ungranted CT request despite ordinary replies; human and cadastro still take priority',async()=>{
 let now=1000,grant;const calls=[],b=new Coordinator({clock:()=>now,acquire:async o=>{calls.push(o.nome);if(o.nome==='cold'){o.onWait({state:'queued'});return await new Promise((resolve,reject)=>{grant=()=>resolve(handle());o.signal.addEventListener('abort',()=>reject(o.signal.reason),{once:true})})}return handle()}});
 b.priorityGrants=2;const cold=job('cold');b.enqueue(cold,'w');now+=3600000;b.poll(cold.id,'w');b.enqueue(job('ordinary','virtus','reply'),'w');await wait();
 assert.equal(b.acquiring.nome,'cold');await b.sweep();assert.equal(b.acquiring.abort.signal.aborted,false);grant();await settled(b,2);assert.deepEqual(calls,['cold','ordinary']);
 const other=new Coordinator({clock:()=>now,acquire:async o=>{calls.push(o.nome);return handle()}});other.priorityGrants=2;
 const aged=job('aged');other.enqueue(aged,'w');now+=3600000;other.poll(aged.id,'w');other.enqueue(job('human','virtus','human'),'w');other.enqueue(job('signup','provision'),'w');await settled(other,3);assert.deepEqual(calls.slice(-3),['human','signup','aged']);
});

test('overdue publishing and opening requests survive ordinary reply polling, but yield safely to cadastro',async()=>{
 for(const [purpose,intent]of [['publish','observe'],['virtus','warm']]){
  let now=1000,first=true,grant;const calls=[],b=new Coordinator({clock:()=>now,acquire:async o=>{calls.push(o.nome);if(o.nome==='overdue'&&first){first=false;o.onWait({state:'queued'});return new Promise((resolve,reject)=>{grant=()=>resolve(handle());o.signal.addEventListener('abort',()=>reject(o.signal.reason),{once:true})})}return handle()}});
  b.priorityGrants=2;const old=job('overdue',purpose,intent);b.enqueue(old,'w');now+=3600000;b.poll(old.id,'w');b.enqueue(job('ordinary','virtus','reply'),'w');await wait();
  assert.equal(b.acquiring.nome,'overdue');now+=40000;b.poll(old.id,'w');await b.sweep();assert.equal(b.acquiring.abort.signal.aborted,false);
  b.enqueue(job('signup','provision'),'w');await b.sweep();await settled(b,3);assert.deepEqual(calls,['overdue','signup','overdue','ordinary']);
 }
});

test('two long business chairs leave the next admission to an overdue inbox instead of a third business job',async()=>{
 let now=1000;const calls=[],b=new Coordinator({clock:()=>now,acquire:async o=>{calls.push(o.nome);return handle()}});
 b.enqueue(job('reply-active','virtus','reply'),'w');b.enqueue(job('post-active','publish'),'w');await settled(b,2);
 const cold=job('overdue-inbox');b.enqueue(cold,'w');now+=300001;b.poll(cold.id,'w');
 b.enqueue(job('reply-next','virtus','reply'),'w');b.enqueue(job('post-next','publish'),'w');
 await settled(b,5);assert.equal(calls[2],'overdue-inbox');
});

test('opening or incomplete-inbox repair gets the next finite priority turn before ordinary replies',async()=>{
 const calls=[],b=new Coordinator({acquire:async o=>{calls.push(o.nome);return handle()}});
 b.enqueue(job('ordinary','virtus','reply'),'w');b.enqueue(job('repair','virtus','warm'),'w');
 await settled(b,2);assert.deepEqual(calls,['repair','ordinary']);
});

test('the selected finite repair retains its pending admission when ordinary replies arrive',async()=>{
 let grant,signal;const calls=[],b=new Coordinator({acquire:async o=>{calls.push(o.nome);if(o.nome==='repair'){signal=o.signal;o.onWait({state:'queued'});return new Promise((resolve,reject)=>{grant=()=>resolve(handle());o.signal.addEventListener('abort',()=>reject(o.signal.reason),{once:true})})}return handle()}});
 b.enqueue(job('repair','virtus','warm'),'w');await wait();b.enqueue(job('reply','virtus','reply'),'w');await b.sweep();assert.equal(signal.aborted,false);grant();await settled(b,2);assert.deepEqual(calls,['repair','reply']);
});

test('continuous warm repairs cannot starve old normal visits and publishing',async()=>{
 let now=1000;const calls=[],b=new Coordinator({clock:()=>now,acquire:async o=>{calls.push(o.nome);return handle()}});
 const old=[job('old-visit'),job('old-post','publish')];old.forEach(j=>b.enqueue(j,'w'));now+=300001;old.forEach(j=>b.poll(j.id,'w'));
 for(let n=0;n<12;n++)b.enqueue(job('repair-'+n,'virtus','warm'),'w');await settled(b,14);
 assert.ok(calls.indexOf('old-visit')<=2,JSON.stringify(calls));assert.ok(calls.indexOf('old-post')<=5,JSON.stringify(calls));
});

test('continuous incomplete-inbox repairs cannot starve an ordinary reply already waiting',async()=>{
 for(const agedVisits of [false,true]){
  let now=1000;const calls=[],b=new Coordinator({clock:()=>now,acquire:async o=>{calls.push(o.nome);return handle()}});
  if(agedVisits){const visit=job('old-visit');b.enqueue(visit,'w');now+=300001;b.poll(visit.id,'w');}
  for(let n=0;n<20;n++)b.enqueue(job('repair-'+n,'virtus','warm'),'w');
  b.enqueue(job('customer-reply','virtus','reply'),'w');await settled(b,agedVisits?22:21);
  assert.ok(calls.indexOf('customer-reply')<=3,JSON.stringify(calls));
  if(agedVisits)assert.ok(calls.indexOf('old-visit')<=2,JSON.stringify(calls));
 }
});
