'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),http=require('node:http'),{once}=require('node:events'),{WebSocketServer}=require('ws'),p=require('./protocol'),{OperationClient}=require('./client');
test('a real edge handshake delayed beyond five seconds completes before exposing its route',{timeout:15000},async()=>{
 const server=http.createServer(),wss=new WebSocketServer({server}),peers=[];let timer;
 server.listen(0,'127.0.0.1');await once(server,'listening');
 wss.on('connection',ws=>{peers.push(ws);timer=setTimeout(()=>{const hello=structuredClone(require('./contract/fixtures.json').frames[0].body);hello.role='CT';ws.send(p.encode(p.F.HELLO,0,hello))},5500)});
 const client=new OperationClient({baseUrl:'http://127.0.0.1:'+server.address().port+'/api/carrier-v2',token:'synthetic-fixture',allowLoopbackTest:true}),op={operationId:require('node:crypto').randomUUID(),binding:{},status:{},result:'not_started'};let route;
 try{const started=Date.now();route=await client.openRoute(op,{heartbeatMs:60000});assert.ok(Date.now()-started>=5000);assert.ok(route.port>0);assert.equal(route.session.closed,false);assert.equal(op.result,'not_started');assert.equal(op.heartbeatError,undefined);}
 finally{clearTimeout(timer);if(route)await route.close();for(const ws of peers)ws.terminate();await new Promise(resolve=>wss.close(resolve));await new Promise(resolve=>server.close(resolve))}
});
