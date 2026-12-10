'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto'),{OperationClient}=require('./client');
const base={baseUrl:'https://api.convenientetecnologia.com/api/carrier-v2',serverId:crypto.randomUUID()};
test('HTML error pages and truncated successful JSON remain retryable transport failures',async()=>{
 for(const status of [200,502,503,530])for(const method of ['request','capabilities']){
  const c=new OperationClient({...base,fetchImpl:async()=>new Response('<!DOCTYPE html>temporary edge outage',{status})});
  await assert.rejects(method==='request'?c.request(''):c.capabilities(),e=>e.message==='cp2_http_invalid_json:'+status&&e.retryable===true);
 }
});
test('authentication and malformed permanent HTTP failures do not become network retries',async()=>{
 for(const status of [401,403,404]){
  const c=new OperationClient({...base,fetchImpl:async()=>new Response('<html>denied</html>',{status})});
  await assert.rejects(c.capabilities(),e=>e.retryable===false);
 }
});
test('a temporary HTML response while queued keeps the exact same admission request',async()=>{
 const c=new OperationClient({...base,fetchImpl:async()=>{}}),id=crypto.randomUUID(),requests=[];let attempts=0;
 c.fetch=async(url,options)=>{requests.push([url.pathname,options.body]);if(++attempts===1)return new Response('<html>gateway</html>',{status:530});return Response.json(url.pathname.endsWith('/ready')?{ok:true,state:'active',binding:{fixture:true}}:{ok:true,state:'granted',leaseId:'fixture',leaseGeneration:1,carrierGeneration:'fixture'})};c.wait=async()=>{};
 const result=await c.acquire({operationId:id,accountId:'fixture',type:'provision',eligiblePhoneIds:['p003']});assert.equal(result.operationId,id);assert.equal(requests[0][1],requests[1][1]);assert.equal(requests.filter(([p])=>p.endsWith('/ready')).length,1);
});
