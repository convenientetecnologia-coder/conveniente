'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{prove}=require('./cadastroProxyProof');
test('temporary proxy proof failure retries on the same chair before touching a browser',async()=>{
 let attempts=0,checks=0;const waits=[],stages=[];
 const result=await prove({port:1,assertHealthy:()=>checks++,noteStage:s=>stages.push(s),sleep:async ms=>waits.push(ms),rail:{proveThroughRail:async p=>{assert.equal(p,1);if(++attempts<3)throw Error('prove_timeout:http_headers');return '{"ip":"fixture"}'},readExit:j=>j}});
 assert.equal(result.ip,'fixture');assert.equal(attempts,3);assert.deepEqual(waits,[1000,2000]);assert.equal(stages.length,3);assert.ok(checks>=6);
});
test('a lost chair aborts recovery before any further network request',async()=>{
 let attempts=0,healthy=true;await assert.rejects(prove({port:1,assertHealthy:()=>{if(!healthy)throw Error('cadastro_proxy_transport_unhealthy')},rail:{proveThroughRail:async()=>{attempts++;healthy=false;throw Error('prove_timeout:tls')}}}),/transport_unhealthy/);assert.equal(attempts,1);
});
test('real authentication failures never retry and repeated proof failures remain bounded',async()=>{
 for(const error of ['HTTP/1.1 403 Forbidden','prove_timeout:http_headers']){let attempts=0;await assert.rejects(prove({port:1,assertHealthy:()=>{},sleep:async()=>{},rail:{proveThroughRail:async()=>{attempts++;throw Error(error)}}}));assert.equal(attempts,error.includes('403')?1:3)}
});
