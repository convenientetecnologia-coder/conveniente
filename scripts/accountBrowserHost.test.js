'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{EventEmitter}=require('node:events');
const host=require('./accountBrowserHost');
test('one live Chrome owns the profile across roles, disconnect does not release a live process',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'native-profile-')),live=new Set([100,200]);
 try{
  const ownership=await host.lock(dir,{ownerPid:100,isAlive:pid=>live.has(pid),inspectProcess:()=>({stale:false})});
  const child=new EventEmitter();child.pid=200;ownership.attach({process:()=>child});
  await assert.rejects(host.lock(dir,{ownerPid:101,isAlive:pid=>live.has(pid),inspectProcess:()=>({stale:false})}),/profile_in_use/);
  assert.equal(ownership.release(),false);assert(fs.existsSync(ownership.file));
  live.delete(200);child.emit('exit');assert.equal(fs.existsSync(ownership.file),false);
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
});
test('a dead worker cannot cause a still-running Chrome to be opened twice',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'native-orphan-')),live=new Set([200]);
 try{
  const file=path.join(dir,'.conveniente-browser-owner.json');fs.writeFileSync(file,JSON.stringify({ownerPid:99,chromePid:200,token:'old'}));
  await assert.rejects(host.lock(dir,{ownerPid:101,isAlive:pid=>live.has(pid),inspectProcess:()=>({stale:false})}),/chrome_exit_unconfirmed/);
  let closed=0;const ownership=await host.lock(dir,{ownerPid:101,isAlive:pid=>live.has(pid),inspectProcess:()=>({stale:false}),recoverOrphan:async pid=>{assert.equal(pid,200);closed++;live.delete(pid)}});
  assert.equal(closed,1);assert.equal(ownership.release(),true);
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
});
test('Virtus and Robe resolve to the canonical account directory, with no new profile alias',()=>{
 const fs=require('node:fs'),vm=require('node:vm'),src=fs.readFileSync(require.resolve('./browser'),'utf8'),a=src.indexOf('function robeProfileDir('),b=src.indexOf('\nfunction ensureRobeProfile',a);
 const robe=vm.runInNewContext('('+src.slice(a,b)+')',{require,String,Error});
 assert.equal(robe('test-account'),host.profileDir('test-account'));assert.throws(()=>host.profileDir('../other'),/invalid/);
});

test('a reused Chrome PID cannot strand a fixed profile after its worker exited',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'native-reused-'));
 try{
  fs.writeFileSync(path.join(dir,'.conveniente-browser-owner.json'),JSON.stringify({ownerPid:99,chromePid:200,token:'old'}));
  const ownership=await host.lock(dir,{ownerPid:101,isAlive:pid=>pid===200,inspectProcess:pid=>({stale:pid===200,reason:'pid_executable_reused'})});
  assert.equal(ownership.release(),true);
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
});
