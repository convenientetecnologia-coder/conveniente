'use strict';
const crypto=require('node:crypto'),net=require('node:net'),{once}=require('node:events'),WebSocket=require('ws');
const {CarrierSession}=require('./session');
async function bounded(signal,timeoutMs,action){
  const deadline=AbortSignal.timeout(timeoutMs),combined=signal?AbortSignal.any([signal,deadline]):deadline;
  combined.throwIfAborted();let cancel;
  const interrupted=new Promise((resolve,reject)=>{cancel=()=>reject(combined.reason||Error('operation_canceled'));combined.addEventListener('abort',cancel,{once:true})});
  try{return await Promise.race([Promise.resolve().then(()=>action(combined)),interrupted])}
  finally{combined.removeEventListener('abort',cancel)}
}
class OperationClient {
  constructor({baseUrl,serverId,token,edgeGeneration=crypto.randomUUID(),allowLoopbackTest=false,fetchImpl=fetch,requestTimeoutMs=90000,protocolTimeoutMs=60000,releaseReceipt=false}){
    const url=new URL(baseUrl);if(url.protocol!=='https:'&&!(allowLoopbackTest&&url.protocol==='http:'&&url.hostname==='127.0.0.1'))throw Error('cp2_tls_required');
    if(!serverId&&!token)throw Error('cp2_server_id_required');
    if(serverId&&!/^[a-f0-9-]{36}$/i.test(serverId))throw Error('cp2_server_id_invalid');
    this.url=url;this.serverId=serverId;this.token=token;this.edgeGeneration=edgeGeneration;this.fetch=fetchImpl;this.operations=new Map();this.releaseReceipt=releaseReceipt===true;
    if(!Number.isSafeInteger(requestTimeoutMs)||requestTimeoutMs<1||!Number.isSafeInteger(protocolTimeoutMs)||protocolTimeoutMs<1)throw Error('invalid_client_timeout');
    this.requestTimeoutMs=requestTimeoutMs;this.protocolTimeoutMs=protocolTimeoutMs;
  }
  headers(){return {'content-type':'application/json','x-edge-generation':this.edgeGeneration,...(this.releaseReceipt?{'x-cp2-release-receipt':'1'}:{}),...(this.serverId?{'x-server-id':this.serverId}:{authorization:'Bearer '+this.token})}}
  async request(path,body,signal){
    const url=new URL(this.url);url.pathname=this.url.pathname.replace(/\/$/,'')+'/v2/operations'+path;
    return bounded(signal,this.requestTimeoutMs,async requestSignal=>{
      const response=await this.fetch(url,{method:body===undefined?'GET':'POST',headers:this.headers(),body:body===undefined?undefined:JSON.stringify(body),signal:requestSignal});
      const data=await require('./httpResponse').decode(response);if(!response.ok||data.ok!==true){const e=Error(data.error||'cp2_http_failure');e.retryable=response.status!==401&&response.status!==403&&(!!data.retryable||response.status>=500);e.nextPollAfterMs=data.nextPollAfterMs;throw e}return data;
    });
  }
  async capabilities(signal){
    const url=new URL(this.url);url.pathname=this.url.pathname.replace(/\/$/,'')+'/capabilities';
    return bounded(signal,this.requestTimeoutMs,async requestSignal=>{
      const response=await this.fetch(url,{headers:this.headers(),signal:requestSignal});const data=await require('./httpResponse').decode(response);
      if(!response.ok||data.ok!==true)throw Error(data.error||'cp2_capabilities_unavailable');return data;
    });
  }
  lease(row){return {leaseId:row.leaseId,leaseGeneration:row.leaseGeneration,carrierGeneration:row.carrierGeneration}}
  async acquire({operationId=crypto.randomUUID(),accountId,type,intent,operationSequence,serverAccountCount,hotUntil,batchSize,eligiblePhoneIds,signal,onWait=()=>{},isReady=async()=>true}){
    const request={operationId,accountId,type,eligiblePhoneIds,...(batchSize===undefined?{}:{batchSize}),...(operationSequence===undefined?{}:{operationSequence}),...(type==='virtus'?{intent:intent||'observe',...(serverAccountCount===undefined?{}:{serverAccountCount}),...(hotUntil===undefined?{}:{hotUntil})}:{})};let status;
    // O chamador conserva operationId antes deste método. O cancelamento não
    // presume que um timeout de enqueue significa que o pedido não foi salvo.
    try{
      let attempts=0;
      for(;;){
        if(signal?.aborted)throw signal.reason||Error('operation_canceled');
        try{status=status?await this.request('/'+operationId,undefined,signal):await this.request('',request,signal);attempts=0}catch(e){
          if(!e.retryable&&e.name!=='TimeoutError'&&e.name!=='TypeError')throw e;
          onWait({operationId,state:'waiting_authority',reason:e.message});
          await this.wait(Math.min(30000,Math.max(1000,e.nextPollAfterMs||1000)*2**Math.min(attempts++,4)),signal);continue;
        }
        if(status.state==='granted')break;
        if(['released','canceled','expired','failed','unknown'].includes(status.state)){const e=Error('cp2_terminal:'+status.state);e.result=status;throw e}
        if(status.state==='active')break;
        onWait(status);await this.wait(Math.max(1000,Math.min(30000,status.nextPollAfterMs||3000)),signal);
      }
      const contextReady=await bounded(signal,this.protocolTimeoutMs,()=>isReady());
      signal?.throwIfAborted();
      if(!contextReady){await this.request('/'+operationId+'/cancel',{...this.lease(status),businessResult:'not_started'},signal);throw Error('operation_context_lost')}
      let ready;
      for(let n=0;n<3;n++){
        try{ready=await this.controlRequest('/'+operationId+'/ready',this.lease(status),signal);break}catch(e){if(!e.retryable||n===2)throw e;await this.wait(Math.max(1000,e.nextPollAfterMs||1000),signal)}
      }
      if(ready.state!=='active'||!ready.binding)throw Error('cp2_activation_unconfirmed');
      const op={operationId,status:ready,binding:ready.binding,result:'not_started',route:null,heartbeatError:null};this.operations.set(operationId,op);return op;
    }catch(error){
      // Cancel é idempotente. Se a resposta se perder, autoridade mantém capacidade
      // contada até fechar; nunca repetir uma ação de negócio para "recuperar".
      const cancelSignal=AbortSignal.timeout(Math.min(10000,this.requestTimeoutMs));
      if(status&&status.state!=='queued')try{await this.request('/'+operationId+'/cancel',{...this.lease(status),businessResult:status.state==='granted'?'not_started':'unknown'},cancelSignal)}catch{}
      else try{await this.request('/'+operationId+'/cancel-queued',{expectedState:'queued'},cancelSignal)}catch{}
      throw error;
    }
  }
  wait(ms,signal){return new Promise((resolve,reject)=>{
    const done=()=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);resolve()};
    const abort=()=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);reject(signal.reason||Error('operation_canceled'))};
    const timer=setTimeout(done,ms*(0.9+Math.random()*0.2));if(signal?.aborted)abort();else signal?.addEventListener('abort',abort,{once:true});
  })}
  control(op,action){
    const prior=op.controlTail||Promise.resolve();
    const task=prior.catch(()=>{}).then(action);
    const tail=task.catch(()=>{});op.controlTail=tail;
    tail.finally(()=>{if(op.controlTail===tail)delete op.controlTail});return task;
  }
  async controlRequest(path,body,signal){
    const deadline=Date.now()+90000;
    for(let attempt=0;;attempt++){
      try{return await this.request(path,body,signal)}catch(error){
        // Busy means this control was not executed. Never replay a browser action.
        if(error.message!=='operation_control_in_flight'||Date.now()>=deadline)throw error;
        await this.wait(Math.min(2000,500*(attempt+1)),signal);
      }
    }
  }
  heartbeat(op){return this.control(op,async()=>{
    if(op.releasing)return op.status;
    // Renewing the same lease is idempotent. A transient HTTP reset must not
    // tear down an otherwise valid data route on its first occurrence. Retry
    // only this control, within the last acknowledged expiry and hard limit.
    const expires=Number(op.status.expiresAt||op.status.ack?.expiresAt);
    const absolute=Number(op.status.ack?.absoluteDeadline||op.binding?.absoluteDeadline);
    const deadline=Math.min(Date.now()+60000,...[expires,absolute].filter(n=>Number.isFinite(n)&&n>0).map(n=>n*1000-5000));
    for(let attempt=0;;attempt++){
      if(op.releasing)return op.status;
      const remaining=Math.floor(deadline-Date.now());
      if(remaining<1)throw Error('cp2_lease_not_active');
      try{
        const response=await bounded(undefined,Math.min(20000,remaining),signal=>this.controlRequest('/'+op.operationId+'/heartbeat',this.lease(op.status),signal));
        const ack=response.acknowledgment;
        if(response.state!=='active'||ack?.source!=='carrier'||ack?.kind!=='heartbeat_ack'||!require('./protocol').sameIdentity(op.binding,ack)||require('./protocol').contextKeys.some(k=>op.binding[k]!==ack[k]))throw Error('cp2_lease_not_active');
        op.status=response;
        if(op.heartbeatRecovery&&!op.heartbeatRecovery.recoveredAt)op.heartbeatRecovery.recoveredAt=Date.now();
        return response;
      }catch(error){
        const retryable=error.name==='TypeError'||error.name==='TimeoutError'||error.retryable===true;
        if(!retryable||['carrier_ack_timeout','control_requires_reconciliation'].includes(error.message)||attempt>=2||Date.now()>=deadline)throw error;
        op.heartbeatRecovery={retries:(op.heartbeatRecovery?.retries||0)+1,lastError:String(error.message||error).slice(0,160),at:Date.now(),recoveredAt:null};
        await this.wait(Math.min(500*(attempt+1),Math.max(1,deadline-Date.now())));
      }
    }
  })}
  phase(op,phase){return this.control(op,()=>{
    if(op.releasing)throw Error('cp2_operation_closing');
    return this.controlRequest('/'+op.operationId+'/phase',{...this.lease(op.status),phase});
  })}
  possibleSideEffect(op){return this.control(op,async()=>{
    if(op.releasing)throw Error('cp2_operation_closing');
    await this.controlRequest('/'+op.operationId+'/possible-side-effect',this.lease(op.status));op.result='unknown';
  })}
  async openRoute(op,{heartbeatMs=10000}={}){
    const url=new URL(this.url);url.protocol=url.protocol==='https:'?'wss:':'ws:';url.pathname=this.url.pathname.replace(/\/$/,'')+'/edge';url.searchParams.set('operationId',op.operationId);
    const connectTimeoutMs=Math.min(this.protocolTimeoutMs,30000);
    const ws=new WebSocket(url,'conveniente.carrier.v2.r2',{headers:{...this.headers(),'x-cp2-browser-budget':'1'},maxPayload:65536,perMessageDeflate:false,handshakeTimeout:connectTimeoutMs});
    const session=new CarrierSession(ws,{authenticated:true,helloTimeoutMs:connectTimeoutMs,requestTimeoutMs:this.protocolTimeoutMs,peerRole:'CT',replyRole:'authority'});await session.ready;
    const sockets=new Set(),flows=new Set();let closing=false,inflightHeartbeat=false;
    const close=async()=>{if(closing)return;closing=true;clearInterval(timer);for(const s of sockets)s.destroy();for(const f of flows)f.destroy();session.close();await new Promise(resolve=>server.close(resolve))};
    const server=net.createServer({pauseOnConnect:true},socket=>{
      sockets.add(socket);socket.on('close',()=>sockets.delete(socket));socket.on('error',()=>{});
      if(closing||op.heartbeatError){socket.destroy();return}
      let flow;try{flow=session.open(op.binding)}catch{socket.destroy();return}flows.add(flow);flow.on('close',()=>flows.delete(flow));
      flow.on('error',error=>{require('./routeHealth').flowError(op,error,session);socket.destroy()});socket.on('close',()=>flow.destroy());
      flow.ready.then(()=>{if(socket.destroyed){flow.destroy();return}socket.pipe(flow).pipe(socket);socket.resume()}).catch(()=>socket.destroy());
    });
    server.listen(0,'127.0.0.1');await once(server,'listening');
    const timer=setInterval(async()=>{
      if(inflightHeartbeat||closing)return;inflightHeartbeat=true;
      try{await this.heartbeat(op)}catch(error){op.heartbeatError=error;await close()}finally{inflightHeartbeat=false}
    },heartbeatMs);timer.unref();
    session.once('disconnected',({error}={})=>{if(closing)return;op.transportError=String(error?.code||error?.message||'carrier_disconnected');close().catch(()=>{});});
    if(session.closed){op.transportError=String(session.failure?.message||'carrier_disconnected');await close();throw session.failure||Error(op.transportError);}
    op.route={port:server.address().port,host:'127.0.0.1',close,session};return op.route;
  }
  async release(op,result=op.result){
    op.releasing=true;
    if(op.route)await op.route.close();
    return this.control(op,async()=>{
    let status;
    for(let attempt=0;attempt<3;attempt++){
      try{status=await this.controlRequest('/'+op.operationId+'/release',{...this.lease(op.status),businessResult:result});break}catch(error){
        if(!error.retryable&&error.name!=='TimeoutError'&&error.name!=='TypeError'&&error.message!=='control_requires_reconciliation')throw error;
        // Retrying closure is safe; never replay the business action. A GET
        // may show the terminal ACK already consumed after HTTP response loss.
        try{const observed=await this.request('/'+op.operationId);if(['released','canceled','expired'].includes(observed.state)){status=observed;break}}catch{}
        if(attempt===2)throw error;await this.wait(1000);
      }
    }
    const accepted=this.releaseReceipt&&status.state==='releasing'&&status.releaseAccepted===true&&status.releaseOperationId===op.operationId;
    if(!accepted&&!['released','canceled','expired'].includes(status.state))throw Error('cp2_release_unconfirmed');
    this.operations.delete(op.operationId);return status;
    });
  }
}
module.exports={OperationClient};
