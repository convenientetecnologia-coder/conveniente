'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),test=require('node:test'),assert=require('node:assert/strict');
const {create}=require('./globalLaunchSpacer');
function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'spacer-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 return path.join(root,'coordinator.db');
}
test('independent connections respect both endpoints, same-profile restarts and launch errors',async t=>{
 const file=fixture(t);
 let now=20000;
 const opts={file,clock:()=>now,wait:async ms=>{now+=ms}};
 const a=create({...opts,random:()=>0}),b=create({...opts,random:()=>1});
 try{
  await a.run('a',async()=>{});
  await a.run('a',async()=>assert.equal(now,20000));
  await assert.rejects(b.run('b',async()=>{assert.equal(now,24000);throw Error('launch failed')}),/launch failed/);
  await a.run('c',async()=>assert.equal(now,38000));
 }finally{a.close();b.close();}
});
test('an aborted waiter does not take a slot or block its successor',async t=>{
 const file=fixture(t),abort=new AbortController(),a=create({file}),b=create({file});
 let finish;
 try{
  const held=a.run('a',()=>new Promise(r=>finish=r));
  const pending=b.run('b',()=>assert.fail('canceled'),{signal:abort.signal});
  abort.abort();await assert.rejects(pending,{name:'AbortError'});finish();await held;
  await b.run('a',async()=>{});
 }finally{a.close();b.close();}
});
test('separate worker processes cannot launch different accounts together',{timeout:30000},async t=>{
 const file=fixture(t),{execFile}=require('node:child_process');
 const worker=async name=>{
  const script="const s=require('./globalLaunchSpacer').create({file:process.argv[1],random:()=>0});s.run(process.argv[2],()=>console.log(Date.now())).finally(()=>s.close())";
  const {stdout}=await require('node:util').promisify(execFile)(process.execPath,['-e',script,file,name],{cwd:__dirname,windowsHide:true});
  return Number(stdout.trim());
 };
 const [a,b]=await Promise.all([worker('alpha'),worker('beta')]);
 assert.ok(Math.abs(a-b)>=4000,'separation '+Math.abs(a-b));
});
