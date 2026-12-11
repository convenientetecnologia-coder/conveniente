'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {OperationClient}=require('./client');
const uuid=()=>crypto.randomUUID();
test('opt-in release accepts durable CT responsibility without inventing remote closure',async()=>{
 const c=client();c.releaseReceipt=true;const op={operationId:uuid(),status:{},result:'unknown'};
 c.request=async()=>({state:'releasing',releaseAccepted:true,releaseOperationId:op.operationId,businessResult:'unknown'});
 const receipt=await c.release(op);assert.equal(receipt.state,'releasing');assert.equal(receipt.businessResult,'unknown');
 c.request=async()=>({state:'releasing',releaseAccepted:true,releaseOperationId:uuid()});await assert.rejects(c.release(op),/release_unconfirmed/);
 c.releaseReceipt=false;c.request=async()=>({state:'releasing',releaseAccepted:true,releaseOperationId:op.operationId});await assert.rejects(c.release(op),/release_unconfirmed/);
});
test('release reconciliation error checks authoritative terminal without repeating business',async()=>{
 const c=client(),op={operationId:uuid(),status:{},result:'confirmed'},paths=[];
 c.request=async path=>{paths.push(path);if(path.endsWith('/release'))throw Error('control_requires_reconciliation');return {state:'released',businessResult:'confirmed'}};
 const result=await c.release(op);assert.equal(result.state,'released');assert.equal(paths.length,2);assert.equal(paths.some(p=>/ready|side-effect/.test(p)),false);
});
test('release com resposta perdida consulta terminal sem repetir ação de negócio',async()=>{
 const c=client(),paths=[];const op={operationId:uuid(),status:{leaseId:'l',leaseGeneration:1,carrierGeneration:uuid()},result:'confirmed'};
 c.request=async path=>{paths.push(path);if(path.endsWith('/release')){const error=Error('carrier_ack_timeout');error.retryable=true;throw error}return {state:'released',businessResult:'confirmed'}};
 const final=await c.release(op,'confirmed');assert.equal(final.state,'released');assert.equal(paths.filter(p=>p.endsWith('/release')).length,1);assert.equal(paths.some(p=>/ready|side-effect/.test(p)),false);
});
test('não permite rede HTTP remota nem operação sem identificação',()=>{
 assert.throws(()=>new OperationClient({baseUrl:'http://example.com/api/carrier-v2',token:'test'}),/tls_required/);
 assert.throws(()=>new OperationClient({baseUrl:'https://example.com/api/carrier-v2'}),/server_id_required/);
});
function client(){const c=new OperationClient({baseUrl:'http://127.0.0.1/api/carrier-v2',token:'test',allowLoopbackTest:true});c.wait=async()=>{};return c;}
function heartbeatFixture(){
 const binding={protocolVersion:2,contractRevision:2,instanceId:uuid(),resourceId:uuid(),executorFence:1,authorityEpoch:uuid(),carrierGeneration:uuid(),operationId:uuid(),leaseId:uuid(),leaseGeneration:1,serverId:uuid()};
 const op={operationId:binding.operationId,binding,status:{...binding,state:'active',expiresAt:Date.now()/1000+90,ack:{absoluteDeadline:Date.now()/1000+600}},result:'not_started'};
 const response=()=>({...binding,state:'active',expiresAt:Date.now()/1000+90,ack:{absoluteDeadline:Date.now()/1000+600},acknowledgment:{...binding,source:'carrier',kind:'heartbeat_ack'}});
 return {c:client(),op,response};
}
test('transient heartbeat HTTP loss retries the same lease and records recovery without a business action',async()=>{
 const {c,op,response}=heartbeatFixture(),paths=[];
 c.request=async path=>{paths.push(path);if(paths.length===1)throw new TypeError('fetch failed');return response()};
 const result=await c.heartbeat(op);
 assert.equal(result.state,'active');assert.equal(paths.length,2);
 assert.ok(paths.every(path=>path==='/'+op.operationId+'/heartbeat'));
 assert.equal(op.heartbeatRecovery.retries,1);assert.ok(op.heartbeatRecovery.recoveredAt);
 assert.equal(op.heartbeatError,undefined);assert.equal(op.result,'not_started');
});
test('heartbeat recovery is bounded to three attempts and does not retry a rejected identity or uncertain carrier ACK',async()=>{
 for(const error of [new TypeError('fetch failed'),Error('cp2_lease_not_active'),Error('carrier_ack_timeout')]){
  const {c,op}=heartbeatFixture();let calls=0;c.request=async()=>{calls++;throw error};
  await assert.rejects(c.heartbeat(op),e=>e===error);
  assert.equal(calls,error instanceof TypeError?3:1);
 }
});
test('heartbeat tolerates a slow control response within the acknowledged lease instead of imposing an eight-second cutoff',async()=>{
 const fs=require('node:fs'),vm=require('node:vm'),source=fs.readFileSync(require.resolve('./client'),'utf8');
 const a=source.indexOf('  heartbeat(op){'),b=source.indexOf('  phase(op,phase)',a),budgets=[];
 const heartbeat=vm.runInNewContext('({'+source.slice(a,b)+'}).heartbeat',{Date,Math,Number,Error,require:name=>require(name),bounded:async(_,ms,action)=>{budgets.push(ms);if(ms<15000)throw Object.assign(Error('slow_control'),{name:'TimeoutError'});return action()}});
 const {c,op,response}=heartbeatFixture();c.request=async()=>response();
 assert.equal((await heartbeat.call(c,op)).state,'active');
 assert.equal(budgets.length,1);assert.equal(budgets[0],20000);
});
test('heartbeat cannot renew an already expired lease or keep waiting past its acknowledged validity',async()=>{
 const {c,op,response}=heartbeatFixture();let calls=0;
 op.status.expiresAt=Date.now()/1000-1;c.request=async()=>{calls++;return response()};
 await assert.rejects(c.heartbeat(op),/lease_not_active/);assert.equal(calls,0);
 op.status.expiresAt=Date.now()/1000+5.06;c.request=async()=>new Promise(()=>{});
 const keep=setTimeout(()=>{},1000),at=Date.now();
 try{await assert.rejects(c.heartbeat(op));assert.ok(Date.now()-at<800)}finally{clearTimeout(keep)}
});

test('worker restart during readiness cannot leave the Index canceled acquisition blocking cadastro',async()=>{
 const {Coordinator}=require('./indexCoordinator');const c=client(),paths=[],calls=[];let lateReady,entered;
 const readinessEntered=new Promise(r=>entered=r),readiness=new Promise(r=>lateReady=r),lease={state:'granted',leaseId:uuid(),leaseGeneration:1,carrierGeneration:uuid()};
 c.request=async path=>{paths.push(path);return path.endsWith('/cancel')?{state:'canceled'}:lease};
 const b=new Coordinator({acquire:async options=>{calls.push(options.nome);if(options.nome==='old-worker'){
  await c.acquire({operationId:uuid(),accountId:options.nome,type:'virtus',eligiblePhoneIds:['p001'],signal:options.signal,isReady:options.isReady});throw Error('canceled worker must not get a handle');
 }return {snapshot:()=>({healthy:true,phase:'active'})};}});
 const old={id:uuid(),nome:'old-worker',purpose:'virtus',intent:'warm'};
 b.enqueue(old,'old',{ready:()=>{entered();return readiness}});await readinessEntered;
 await b.command(old.id,'old','cancel');b.enqueue({id:uuid(),nome:'cadastro',purpose:'provision',intent:'observe'},'new');
 let timer,stop=false;try{await Promise.race([new Promise(resolve=>{const poll=()=>{if(stop)return;b.snapshot().active===1?resolve():setImmediate(poll)};poll()}),new Promise((_,reject)=>timer=setTimeout(()=>reject(Error('canceled readiness pinned the Index')),250))]);}finally{stop=true;clearTimeout(timer);lateReady(true)}
 assert.deepEqual(calls,['old-worker','cadastro']);assert.equal(b.snapshot().pendingCt,0);assert.ok(paths.some(p=>p.endsWith('/cancel')));assert.equal(c.operations.size,0);
 lateReady(true);await new Promise(setImmediate);assert.equal(paths.some(p=>p.endsWith('/ready')),false);
});

test('Index cancellation interrupts ready activation and closes the offered identity without a browser effect',async()=>{
 let entered;const readyStarted=new Promise(r=>entered=r),abort=new AbortController(),paths=[];
 const lease={state:'granted',leaseId:uuid(),leaseGeneration:1,carrierGeneration:uuid()};
 const c=new OperationClient({baseUrl:'https://example.com/api/carrier-v2',serverId:uuid(),fetchImpl:async url=>{
  paths.push(url.pathname);if(url.pathname.endsWith('/ready')){entered();return new Promise(()=>{})}
  return {ok:true,json:async()=>({ok:true,...(url.pathname.endsWith('/cancel')?{state:'canceled'}:lease)})};
 }});
 const task=c.acquire({operationId:uuid(),accountId:'restart',type:'virtus',eligiblePhoneIds:['p001'],signal:abort.signal});
 await readyStarted;abort.abort(Error('worker_stopped'));await assert.rejects(task,/worker_stopped/);
 assert.ok(paths.some(p=>p.endsWith('/cancel')));assert.equal(c.operations.size,0);assert.equal(paths.some(p=>p.endsWith('/possible-side-effect')),false);
});
test('fila não executa readiness, heartbeat ou efeito de negócio enquanto aguarda',async()=>{
 const c=client(),lease={leaseId:'lease',leaseGeneration:1,carrierGeneration:uuid()},requests=[];let polls=0,ready=0,waits=0;
 c.request=async(path,body)=>{requests.push({path,body});if(path.endsWith('/ready'))return {state:'active',binding:{synthetic:true},...lease};if(body?.accountId)return {state:'queued'};return ++polls<3?{state:'queued',nextPollAfterMs:2000}:{state:'granted',...lease}};
 const id=uuid(),op=await c.acquire({operationId:id,accountId:'synthetic',type:'publish',eligiblePhoneIds:['p001'],isReady:async()=>{ready++;return true},onWait:()=>waits++});
 assert.equal(op.operationId,id);assert.equal(ready,1);assert.equal(waits,3);assert.equal(requests.filter(x=>x.path.endsWith('/ready')).length,1);assert.equal(requests.some(x=>/side-effect|heartbeat/.test(x.path)),false);
});
test('contexto perdido cancela oferta sem ativar nem consumir efeito',async()=>{
 const c=client(),requests=[],lease={state:'granted',leaseId:'old',leaseGeneration:1,carrierGeneration:uuid()};
 c.request=async(path,body)=>{requests.push(path);return lease};
 await assert.rejects(c.acquire({operationId:uuid(),accountId:'synthetic',type:'renew',eligiblePhoneIds:['p001'],isReady:async()=>false}),/context_lost/);
 assert.equal(requests.some(x=>x.endsWith('/ready')),false);assert.ok(requests.some(x=>x.endsWith('/cancel')));
});
test('resultado unknown terminal não repete ativação ou envio',async()=>{
 const c=client(),paths=[];c.request=async path=>{paths.push(path);return {state:'unknown'}};
 await assert.rejects(c.acquire({operationId:uuid(),accountId:'synthetic',type:'identity',eligiblePhoneIds:['p001']}),/cp2_terminal:unknown/);
 assert.equal(paths.some(p=>p.endsWith('/ready')),false);
});
test('abort em espera remove timer e mantém identidade para cancelamento',async()=>{
 const c=client(),abort=new AbortController(),paths=[];c.wait=OperationClient.prototype.wait;
 c.request=async path=>{paths.push(path);return {state:'queued',nextPollAfterMs:30000}};
 const op=c.acquire({operationId:uuid(),accountId:'synthetic',type:'identity',eligiblePhoneIds:['p001'],signal:abort.signal,onWait:()=>abort.abort(Error('operator_canceled'))});
 await assert.rejects(op,/operator_canceled/);assert.ok(paths.some(p=>p.endsWith('/cancel-queued')));
});
test('cópias de protocolo e transporte CT/edge não divergem',{skip:!process.env.CT_SOURCE_ROOT},()=>{
 const fs=require('node:fs'),path=require('node:path');
 for(const file of ['protocol.js','session.js'])assert.equal(fs.readFileSync(path.join(__dirname,file),'utf8').replace(/\r\n/g,'\n'),fs.readFileSync(path.join(process.env.CT_SOURCE_ROOT,'lib/carrierV2',file),'utf8').replace(/\r\n/g,'\n'));
});

test('HTTP e WS usam ID de servidor sem Authorization mesmo com token antigo',()=>{const c=new OperationClient({baseUrl:'https://example.com/api/carrier-v2',serverId:'11111111-1111-1111-1111-111111111111',token:'old'});assert.equal(c.headers()['x-server-id'],c.serverId);assert.equal(c.headers().authorization,undefined)});

test('heartbeat e marcação do clique aguardam a mesma fila de controle',async()=>{
 const c=client();
 const binding={protocolVersion:2,contractRevision:2,instanceId:uuid(),resourceId:uuid(),executorFence:1,authorityEpoch:uuid(),carrierGeneration:uuid(),operationId:uuid(),leaseId:uuid(),leaseGeneration:1,serverId:uuid()};
 const op={operationId:binding.operationId,binding,status:{...binding,state:'active'},result:'not_started'};
 let done;const gate=new Promise(r=>done=r),paths=[];
 c.request=async path=>{paths.push(path);if(path.endsWith('/heartbeat')){await gate;return {...binding,state:'active',acknowledgment:{...binding,source:'carrier',kind:'heartbeat_ack'}}}return {state:'active'}};
 const heartbeat=c.heartbeat(op),mark=c.possibleSideEffect(op);await new Promise(setImmediate);
 assert.equal(paths.length,1);assert.match(paths[0],/heartbeat$/);done();await Promise.all([heartbeat,mark]);
 assert.equal(paths.length,2);assert.match(paths[1],/possible-side-effect$/);assert.equal(op.result,'unknown');
});
test('liberação espera controle anterior e bloqueia novos efeitos sem repetir clique',async()=>{
 const c=client(),op={operationId:uuid(),status:{leaseId:'l',leaseGeneration:1,carrierGeneration:uuid()},result:'confirmed'};
 let done;const gate=new Promise(r=>done=r),paths=[];
 const pending=c.control(op,async()=>{paths.push('pending');await gate});
 c.request=async path=>{paths.push(path);return {state:'released'}};
 const release=c.release(op);const effect=c.possibleSideEffect(op);await new Promise(setImmediate);assert.deepEqual(paths,['pending']);done();await pending;await release;await assert.rejects(effect,/operation_closing/);assert.equal(paths.filter(p=>p.endsWith('/release')).length,1);assert.equal(paths.some(p=>p.endsWith('/possible-side-effect')),false);
});
test('busy conhecido tenta somente controle; timeout incerto não é repetido',async()=>{
 const c=client();let n=0;c.request=async()=>{if(++n<3)throw Error('operation_control_in_flight');return {ok:true}};
 assert.equal((await c.controlRequest('/control',{})).ok,true);assert.equal(n,3);
 n=0;c.request=async()=>{n++;throw Error('carrier_ack_timeout')};await assert.rejects(c.controlRequest('/control',{}),/ack_timeout/);assert.equal(n,1);
});

test('release ocupado aguarda apenas controle sem bloquear definitivamente o turno',async()=>{const c=client(),op={operationId:uuid(),status:{leaseId:'l',leaseGeneration:1,carrierGeneration:uuid()},result:'not_started'};let calls=0;c.request=async()=>{if(++calls<=5)throw Error('operation_control_in_flight');return {state:'released'}};const r=await c.release(op);assert.equal(r.state,'released');assert.equal(calls,6)});

test('capabilities probe obeys the Index cancellation signal before any admission',async()=>{
 const abort=new AbortController();const c=new OperationClient({baseUrl:'https://example.com/api/carrier-v2',serverId:uuid(),fetchImpl:async(url,options)=>{return new Promise((resolve,reject)=>{options.signal.addEventListener('abort',()=>reject(options.signal.reason),{once:true})})}});
 const pending=c.capabilities(abort.signal);abort.abort(Error('proxy_acquisition_stalled'));await assert.rejects(pending,/proxy_acquisition_stalled/);assert.equal(c.operations.size,0);
});

test('canceling admission cannot wait forever on an unresponsive fetch or response body',async()=>{
 const keepAlive=setInterval(()=>{},1000);
 try{
  for(const blockedBody of [false,true]){
   const c=new OperationClient({baseUrl:'https://example.com/api/carrier-v2',serverId:uuid(),requestTimeoutMs:30,fetchImpl:async()=>blockedBody?{ok:true,json:()=>new Promise(()=>{})}:new Promise(()=>{})});
   await assert.rejects(c.request('/fixture'),e=>e.name==='TimeoutError');
   await assert.rejects(c.capabilities(),e=>e.name==='TimeoutError');
  }
 }finally{clearInterval(keepAlive)}
});

test('an explicit Index cancellation stops an HTTP body wait even when the body ignores abort',async()=>{
 const abort=new AbortController(),c=new OperationClient({baseUrl:'https://example.com/api/carrier-v2',serverId:uuid(),fetchImpl:async()=>({ok:true,json:()=>new Promise(()=>{})})});
 const task=c.request('/queued',undefined,abort.signal);await new Promise(setImmediate);abort.abort(Error('proxy_priority_yield'));await assert.rejects(task,/proxy_priority_yield/);
});
