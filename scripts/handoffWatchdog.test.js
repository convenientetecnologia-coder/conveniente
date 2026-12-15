'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const {EventEmitter}=require('node:events'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const host=require('./accountBrowserHost');

async function fixture(t) {
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'handoff-owner-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const p=new EventEmitter();p.pid=567876;p.spawnargs=['chrome','--user-data-dir='+dir];
 const b=new EventEmitter();let active=true,forced=0,now=0;
 b.process=()=>p;b.close=()=>new Promise(()=>{});b.isConnected=()=>active;
 const opts={isAlive:()=>active,clock:()=>now,sleep:async ms=>{now+=ms}};
 p.kill=signal=>{assert.equal(signal,'SIGKILL');forced++;active=false;p.signalCode=signal;p.emit('exit');b.emit('disconnected');return true};
 const owner=await host.lock(dir,opts);owner.attach(b);b.__ctProfileOwnership=owner;
 return {b,p,opts,owner,forced:()=>forced,now:()=>now};
}
test('hung close forces only the attached native child after 25s and releases the profile after exit',{timeout:3000},async t=>{
 const f=await fixture(t);
 await host.closeAndWait(f.b,f.opts);
 assert.equal(f.forced(),1);assert.equal(f.now(),25000);assert.equal(fs.existsSync(f.owner.file),false);
});
test('a different token, profile, PID or child never authorizes termination',{timeout:3000},async t=>{
 for(const key of ['token','profile','pid','child']){
  const f=await fixture(t);
  if(key==='token'||key==='pid'){
   const row=JSON.parse(fs.readFileSync(f.owner.file));if(key==='token')row.token='new';else row.chromePid++;
   fs.writeFileSync(f.owner.file,JSON.stringify(row));
  }
  if(key==='profile')f.p.spawnargs=['chrome','--user-data-dir=elsewhere'];
  if(key==='child')f.b.process=()=>({...f.p});
  await assert.rejects(host.closeAndWait(f.b,f.opts),/unconfirmed/);assert.equal(f.forced(),0);assert(fs.existsSync(f.owner.file));
 }
});
test('a failed drain cannot pause or close the working browser and keeps no reservation',async()=>{
 const nome='hold-before-close',b=new EventEmitter();b.isConnected=()=>true;host.register(nome,b);
 let touches=0;
 host.setWorkLifecycle(nome,{drain:async()=>{throw Error('account_drain_timeout')},pause:async()=>{touches++},launch:async()=>{touches++}});
 await assert.rejects(host.openWork(nome,b,{close:async()=>{touches++}}),/drain_timeout/);
 assert.equal(touches,0);assert.equal(host.workPending(nome),false);
});
test('one watchdog bounds the whole close including retries and a stalled pause',{timeout:2000},async()=>{
 for(const mode of ['close','pause','retry','launch']){
  const nome='stalled-'+mode,b=new EventEmitter();let connected=true;
  b.isConnected=()=>connected;host.register(nome,b);
  let launch=0;
  host.setWorkLifecycle(nome,{pause:async()=>{if(mode==='pause')await new Promise(()=>{})},launch:async()=>{launch++;await new Promise(()=>{})},resume:async()=>{}});
  const close=async()=>{if(mode==='retry')throw Error('fixture_close');if(mode==='launch'){connected=false;return}await new Promise(()=>{})};
  await assert.rejects(host.openWork(nome,b,{close,watchdogMs:35}),/watchdog|fixture_close/);
  await new Promise(r=>setTimeout(r,60));
  assert(!host.workPending(nome));assert.equal(launch,mode==='launch'?1:0);
 }
});
test('a long business task has no close watchdog until handed back',async()=>{
 const nome='active-long-work',a=new EventEmitter(),b=new EventEmitter();
 a.isConnected=b.isConnected=()=>true;host.register(nome,a);b._convenienteNome=nome;
 host.setWorkLifecycle(nome,{pause:async()=>{},launch:async()=>b,resume:async()=>{}});
 const h=await host.openWork(nome,a,{close:async()=>{},watchdogMs:20});
 await new Promise(r=>setTimeout(r,50));assert(host.workPending(nome));await h.close();assert(!host.workPending(nome));
});
test('a detached CDP controller cannot retire a Chrome adopted by a new connection',async t=>{
 const f=await fixture(t),next=new EventEmitter(),name='owned-reconnect';
 const endpoint='ws://127.0.0.1/test';
 f.b.wsEndpoint=()=>endpoint;
 next.wsEndpoint=()=>endpoint+'-wrong';next.process=()=>null;
 next.isConnected=()=>f.forced()===0;next.close=f.b.close;
 host.register(name,f.b);f.b.isConnected=()=>false;f.b.emit('disconnected');
 assert.throws(()=>host.reconnect(name,f.b,next),/unconfirmed/);
 next.wsEndpoint=()=>endpoint;
 host.reconnect(name,f.b,next);
 assert.equal(host.get(name),next);
 assert.equal(f.owner.childFor(next),f.p);
 assert.equal(host.retireDisconnected(name,f.b),false);
 assert.equal(f.forced(),0);
 await host.closeAndWait(next,f.opts);
 assert.equal(f.forced(),1);assert(!fs.existsSync(f.owner.file));
});
test('lost connection with no adopter retires just its own live child',async t=>{
 const f=await fixture(t),name='lost-cdp';
 host.register(name,f.b);
 assert.equal(host.retireDisconnected(name,f.b),false);
 f.b.isConnected=()=>false;f.b.emit('disconnected');
 assert.equal(host.retireDisconnected(name,f.b),true);
 assert.equal(f.forced(),1);assert(!fs.existsSync(f.owner.file));
});
test('normal profile startup and launch retries never kill by name or remove native locks',()=>{
 const src=fs.readFileSync(require.resolve('./browser'),'utf8');
 const open=src.slice(src.indexOf('profileOwnership=await'),src.indexOf('profileOwnership.attach(browser)'));
 assert(open.length>100);assert.doesNotMatch(open,/killChromeProfileProcesses|cleanupUserDataLocks/);
});
