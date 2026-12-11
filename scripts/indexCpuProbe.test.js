'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{spawn}=require('node:child_process');
const {collect,summarize}=require('./indexCpuProbe');
test('profile summary retains call locations and bounded timing, without debugger values',()=>{
 const out=summarize({startTime:0,endTime:4000,nodes:[{id:1,callFrame:{functionName:'root'},children:[2]},{id:2,callFrame:{functionName:'fsyncSync',url:'node:fs',lineNumber:10}}],samples:[2,2,1],timeDeltas:[1000,2000,1000]});
 assert.equal(out.self[0].function,'fsyncSync');assert.equal(out.self[0].ms,3);assert.equal(out.inclusive[0].ms,4);
});
test('opt-in probe samples the exact live child and closes its inspector without killing it',{timeout:60000},async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'index-cpu-probe-'));fs.mkdirSync(path.join(root,'dados'));
 fs.writeFileSync(path.join(root,'index.js'),'setInterval(()=>{Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,50)},100);');
 const child=spawn(process.execPath,['--inspect-port=19229',path.join(root,'index.js')],{windowsHide:true,stdio:'ignore'});
 try{
  await new Promise(r=>setTimeout(r,300));fs.writeFileSync(path.join(root,'dados/index_heartbeat.json'),JSON.stringify({pid:child.pid,bootTs:Date.now()}));
  const result=await collect({root,port:19229,durationMs:1000});
  assert.equal(result.pid,child.pid);assert.ok(result.samples>0);assert.ok(result.inclusive.length>0);assert.equal(fs.existsSync(path.join(root,'dados/index_cpu_probe.lock')),false);
  await new Promise(r=>setTimeout(r,200));process.kill(child.pid,0);
  await assert.rejects(fetch('http://127.0.0.1:19229/json/list',{signal:AbortSignal.timeout(1000)}));
 }finally{child.kill();await new Promise(r=>child.once('exit',r));fs.rmSync(root,{recursive:true,force:true})}
});
