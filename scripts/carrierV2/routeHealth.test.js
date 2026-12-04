'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),net=require('node:net'),{once,EventEmitter}=require('node:events'),{Duplex}=require('node:stream');
const {flowError}=require('./routeHealth');
test('individual upstream errors remain observable without invalidating a healthy chair',()=>{
 const op={};for(const code of ['upstream_closed_during_write','internal_error','capacity','connect_timeout','upstream_refused','ECONNRESET'])flowError(op,Error(code),{closed:false},100);
 assert.equal(op.transportError,undefined);assert.equal(op.flowErrors,6);assert.equal(op.lastFlowError.code,'ECONNRESET');
 for(const code of ['unauthorized','revoked','lease_expired','protocol_error','stale_generation']){const op={};flowError(op,Error(code),{closed:false});assert.equal(op.transportError,code)}
 const lost={};flowError(lost,Error('carrier_disconnected'),{closed:true});assert.equal(lost.transportError,'carrier_disconnected');
});
test('real local route continues after one failed socket; channel loss with zero active sockets still invalidates the chair',async()=>{
 const source=fs.readFileSync(require.resolve('./client'),'utf8'),a=source.indexOf('  async openRoute('),b=source.indexOf('  async release(',a);
 class Session extends EventEmitter{constructor(){super();this.ready=Promise.resolve();this.closed=false;Session.last=this;this.rows=[];}open(){const f=new Duplex({read(){},write(_b,_e,done){done()}});f.ready=Promise.resolve();f.on('error',()=>{});this.rows.push(f);return f;}close(){if(this.closed)return;this.closed=true;this.emit('disconnected',{error:Error('session_closed')})}}
 const open=vm.runInNewContext('({'+source.slice(a,b)+'}).openRoute',{URL,WebSocket:class {},CarrierSession:Session,net,once,setInterval,clearInterval,require});
 const client={url:new URL('http://127.0.0.1/api/carrier-v2'),headers:()=>({}),protocolTimeoutMs:1000,heartbeat:async()=>{}};const op={operationId:'fixture',binding:{}};let s1,s2;
 try{
  const route=await open.call(client,op,{heartbeatMs:10000}),session=Session.last;
  s1=net.createConnection(route.port,'127.0.0.1');s1.on('error',()=>{});await once(s1,'connect');await new Promise(setImmediate);
  const closed=once(s1,'close');session.rows[0].destroy(Error('upstream_closed_during_write'));await closed;
  assert.equal(op.transportError,undefined);assert.equal(op.lastFlowError.code,'upstream_closed_during_write');
  s2=net.createConnection(route.port,'127.0.0.1');s2.on('error',()=>{});await once(s2,'connect');await new Promise(setImmediate);
  const received=once(s2,'data');session.rows[1].push('NEXT_RESOURCE_OK');assert.equal(String((await received)[0]),'NEXT_RESOURCE_OK');
  s2.destroy();await new Promise(setImmediate);session.closed=true;session.emit('disconnected',{error:Error('carrier_disconnected')});
  assert.equal(op.transportError,'carrier_disconnected');await route.close();
 }finally{s1?.destroy();s2?.destroy();await op.route?.close();}
});
