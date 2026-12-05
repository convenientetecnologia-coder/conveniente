'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{wait}=require('./loginCompletion');
function fixture(){let at=0,calls=0;return {get at(){return at},get calls(){return calls},options:{page:{},clock:()=>at,sleep:async ms=>at+=ms,inspect:async()=>{calls++;return {authenticated:at>=120000}}}};}
test('submitted login waits for two-minute hydration and stable authentication',async()=>{
 const f=fixture();assert.equal((await wait(f.options)).ok,true);assert.ok(f.at>=122000);assert.ok(f.calls>1);
});
test('navigation contexts can change while the submitted login finishes',async()=>{
 const f=fixture();let calls=0;const result=await wait({...f.options,inspect:async()=>{if(++calls<4)throw Error('Execution context was destroyed, most likely because of a navigation.');return {authenticated:true}}});assert.equal(result.ok,true);assert.ok(f.at>=3500);
});
test('an explicit rejected password stops without waiting or replaying submission',async()=>{
 const f=fixture();const result=await wait({...f.options,inspect:async()=>({error:'password_rejected'})});assert.equal(result.error,'password_rejected');assert.equal(f.at,0);
});
test('waiting cannot turn an incomplete login into success',async()=>{
 const f=fixture();const result=await wait({...f.options,timeoutMs:5000,inspect:async()=>({authenticated:false})});assert.equal(result.ok,false);assert.equal(result.error,'login_result_unconfirmed');assert.equal(f.at,5000);
});
test('loss of chair pauses inspection until health returns and respects the authority deadline',async()=>{
 const f=fixture();let inspected=0;const browser={__ctIsolatedFlow:{proxyRequired:true,rail:{isProxyArmed:true,operationSnapshot:()=>({healthy:f.at>=3000,absoluteDeadline:20})}}};
 const page={browser:()=>browser};const result=await wait({...f.options,page,inspect:async()=>{inspected++;assert.ok(f.at>=3000);return {authenticated:true}}});assert.equal(result.ok,true);assert.ok(inspected>0);
 const stopped=fixture();let touched=0;const unavailable={__ctIsolatedFlow:{proxyRequired:true,rail:{isProxyArmed:false,operationSnapshot:()=>({healthy:false,absoluteDeadline:4})}}};
 await assert.rejects(wait({...stopped.options,page:{browser:()=>unavailable},inspect:async()=>{touched++;return {authenticated:true}}}),/interaction_without_healthy_proxy_turn/);assert.equal(touched,0);assert.ok(stopped.at<=1000);
});
test('a real security challenge is propagated rather than turned into a generic login timeout',async()=>{
 const f=fixture();await assert.rejects(wait({...f.options,inspect:async()=>{throw Error('account_security:account_code_email')}}),/account_security:account_code_email/);
});
