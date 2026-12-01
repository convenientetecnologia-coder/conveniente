'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const source=fs.readFileSync(require.resolve('./dashboard'),'utf8');
function handler(httpJson){const begin=source.indexOf('async function execLoginRemediate(cmd) {'),end=source.indexOf('// ===== NOVO: Deletar perfis remotamente',begin);const ctx={httpJson,sleep:async()=>{},provisionAudit:{append(){}},Date};vm.createContext(ctx);vm.runInContext(source.slice(begin,end),ctx);return ctx.execLoginRemediate;}

test('remote login waits for the worker budget and does not replay through localhost',async()=>{
 let calls=0;
 const run=handler(async(path,opts)=>{calls++;assert.equal(path,'/api/perfis/a/login-remediate');assert.equal(opts.timeoutMs,630000);assert.equal(opts.body.options.timeoutMs,600000);assert.equal(opts.body.timeoutMs,600000);assert.equal(opts.allowUrlFallback,false);return{ok:true,result:{verified:true}}});
 assert.equal((await run({id:'x',payload:{profileName:'a',timeoutMs:600000}})).ok,true);assert.equal(calls,1);
});

test('uncertain timeout keeps its technical evidence and never repeats an accepted mutation',async()=>{
 let calls=0;const run=handler(async()=>{calls++;throw Error('local_http_failed:timeout');});
 const out=await run({payload:{profileName:'a'}});assert.equal(calls,1);assert.equal(out.ok,false);assert.equal(out.error,'local_http_failed:timeout');
});

test('only explicit worker unavailable is retried; a final account restriction is returned once',async()=>{
 let calls=0;const run=handler(async()=>++calls<3?{ok:false,error:'worker off'}:{ok:true});assert.equal((await run({payload:{nome:'a'}})).ok,true);assert.equal(calls,3);
 calls=0;const blocked=handler(async()=>{calls++;return{ok:false,error:'captcha_checkpoint'}});assert.equal((await blocked({payload:{nome:'a'}})).error,'captcha_checkpoint');assert.equal(calls,1);
});
