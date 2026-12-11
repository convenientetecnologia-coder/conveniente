'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),http=require('node:http'),{once}=require('node:events'),{WebSocketServer}=require('ws'),crypto=require('node:crypto');
const {OperationClient}=require('./client'),p=require('./protocol');

test('a real HTTP reset during heartbeat preserves the same live edge and retries no browser operation',{timeout:5000},async()=>{
 const id=()=>crypto.randomUUID(),binding={protocolVersion:2,contractRevision:2,instanceId:id(),resourceId:id(),executorFence:1,authorityEpoch:id(),carrierGeneration:id(),operationId:id(),leaseId:id(),leaseGeneration:1,serverId:id()};
 const paths=[],peers=[];let recovered;
 const done=new Promise(resolve=>recovered=resolve);
 const server=http.createServer((req,res)=>{
  paths.push(req.url);
  if(paths.length===1){req.socket.destroy();return;}
  res.setHeader('content-type','application/json');
  res.end(JSON.stringify({ok:true,...binding,state:'active',expiresAt:Date.now()/1000+90,ack:{absoluteDeadline:Date.now()/1000+600},acknowledgment:{...binding,source:'carrier',kind:'heartbeat_ack'}}));
 });
 const wss=new WebSocketServer({server});
 wss.on('connection',ws=>{peers.push(ws);const hello=structuredClone(require('./contract/fixtures.json').frames[0].body);hello.role='CT';ws.send(p.encode(p.F.HELLO,0,hello));});
 server.listen(0,'127.0.0.1');await once(server,'listening');
 const c=new OperationClient({baseUrl:'http://127.0.0.1:'+server.address().port+'/api/carrier-v2',token:'synthetic-fixture',allowLoopbackTest:true});
 c.wait=async()=>{};
 const heartbeat=c.heartbeat.bind(c);c.heartbeat=async op=>{const result=await heartbeat(op);recovered();return result;};
 const op={operationId:binding.operationId,binding,status:{...binding,expiresAt:Date.now()/1000+90},result:'not_started'};
 let route;
 try{
  route=await c.openRoute(op,{heartbeatMs:20});await done;
  assert.equal(paths.length,2);assert.ok(paths.every(path=>path.endsWith('/'+op.operationId+'/heartbeat')));
  assert.equal(route.session.closed,false);assert.equal(op.heartbeatError,undefined);
  assert.equal(op.heartbeatRecovery.retries,1);assert.ok(op.heartbeatRecovery.recoveredAt);
  assert.equal(op.result,'not_started');
 }finally{
  if(route)await route.close();for(const ws of peers)ws.terminate();
  await new Promise(resolve=>wss.close(resolve));server.closeAllConnections?.();await new Promise(resolve=>server.close(resolve));
 }
});
