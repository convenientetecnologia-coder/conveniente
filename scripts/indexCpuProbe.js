'use strict';
// Opt-in, bounded CPU sampling of this installation's live Index. No business
// commands or arbitrary debugger expressions are accepted from the caller.
const fs=require('node:fs'),path=require('node:path'),WebSocket=require('ws');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function summarize(profile){
 const nodes=new Map(profile.nodes.map(n=>[n.id,n])),parents=new Map(),self=new Map(),inclusive=new Map();
 for(const n of nodes.values())for(const child of n.children||[])parents.set(child,n.id);
 for(let i=0;i<(profile.samples||[]).length;i++){
  const id=profile.samples[i],us=profile.timeDeltas?.[i]||1000;self.set(id,(self.get(id)||0)+us);
  let p=id;const seen=new Set();while(p&&!seen.has(p)){seen.add(p);inclusive.set(p,(inclusive.get(p)||0)+us);p=parents.get(p)}
 }
 const row=(id,us)=>{const n=nodes.get(id),c=n?.callFrame||{};return {function:c.functionName||'(anonymous)',file:String(c.url||'').slice(-240),line:(c.lineNumber??-1)+1,ms:Math.round(us/1000)}};
 return {durationMs:Math.round((profile.endTime-profile.startTime)/1000),samples:profile.samples?.length||0,self:[...self].sort((a,b)=>b[1]-a[1]).slice(0,35).map(([id,us])=>row(id,us)),inclusive:[...inclusive].sort((a,b)=>b[1]-a[1]).slice(0,45).map(([id,us])=>row(id,us))};
}
async function endpoint(port){
 const r=await fetch('http://127.0.0.1:'+port+'/json/list',{signal:AbortSignal.timeout(1000)});
 if(!r.ok)throw Error('probe_inspector_unavailable');const rows=await r.json();return rows[0]?.webSocketDebuggerUrl||null;
}
async function collect({root=path.resolve(__dirname,'..'),port=9229,durationMs=20000}={}){
 durationMs=Math.max(1000,Math.min(30000,Number(durationMs)||20000));
 const beat=JSON.parse(fs.readFileSync(path.join(root,'dados/index_heartbeat.json'),'utf8'));
 const pid=Number(beat.pid);if(!Number.isSafeInteger(pid)||pid<=4||pid===process.pid)throw Error('probe_invalid_index_pid');
 process.kill(pid,0);
 let existing;try{existing=await endpoint(port)}catch{}
 if(existing)throw Error('probe_inspector_already_in_use');
 const dir=path.join(root,'dados'),lock=path.join(dir,'index_cpu_probe.lock');let fd;
 try{fd=fs.openSync(lock,'wx')}catch(error){if(error.code==='EEXIST')throw Error('probe_already_running');throw error}
 let ws,opened=false,ownedInspector=false;const pending=new Map();let seq=0;
 const rpc=(method,params={})=>new Promise((resolve,reject)=>{
  const id=++seq,timer=setTimeout(()=>{pending.delete(id);reject(Error('probe_rpc_timeout:'+method))},45000);
  pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params}),error=>{if(error){clearTimeout(timer);pending.delete(id);reject(error)}});
 });
 try{
  process._debugProcess(pid);opened=true;
  let url;const until=Date.now()+15000;
  while(!url&&Date.now()<until){try{url=await endpoint(port)}catch{}if(!url)await wait(100)}
  if(!url)throw Error('probe_inspector_start_timeout');
  ws=new WebSocket(url);await new Promise((resolve,reject)=>{ws.once('open',resolve);ws.once('error',reject)});
  ws.on('message',raw=>{let msg;try{msg=JSON.parse(raw)}catch{return}const request=pending.get(msg.id);if(!request)return;pending.delete(msg.id);clearTimeout(request.timer);msg.error?request.reject(Error('probe_debugger_error')):request.resolve(msg.result)});
  const actual=(await rpc('Runtime.evaluate',{expression:'JSON.stringify({pid:process.pid,main:process.argv[1]})',returnByValue:true})).result?.value;
  const identity=JSON.parse(actual||'null');
  ownedInspector=identity?.pid===pid;
  if(identity?.pid!==pid||path.resolve(identity.main||'').toLowerCase()!==path.join(root,'index.js').toLowerCase())throw Error('probe_index_identity_mismatch');
  await rpc('Profiler.enable');await rpc('Profiler.setSamplingInterval',{interval:1000});await rpc('Profiler.start');
  await wait(durationMs);
  const {profile}=await rpc('Profiler.stop');await rpc('Profiler.disable');
  const result={at:Date.now(),pid,bootTs:beat.bootTs,...summarize(profile)};
  // One summary file, no heap values, message payloads, environment or raw profile.
  fs.writeFileSync(path.join(dir,'index_cpu_probe.json'),JSON.stringify(result,null,2));
  return result;
 }finally{
  if(opened&&ownedInspector&&ws?.readyState===WebSocket.OPEN){
   // Schedule after the debugger response so the close never waits on itself.
   try{await rpc('Runtime.evaluate',{expression:'setTimeout(()=>process._debugEnd(),0); true',returnByValue:true})}catch{}
  }
  for(const request of pending.values()){clearTimeout(request.timer);request.reject(Error('probe_closed'))}pending.clear();
  try{ws?.terminate()}catch{}
  try{fs.closeSync(fd)}catch{}try{fs.unlinkSync(lock)}catch{}
 }
}
module.exports={collect,summarize};
