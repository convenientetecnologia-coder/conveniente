'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
test('collector refuses cookie input even when a legacy caller supplies a valid TXT jar',async()=>{
 const source=fs.readFileSync(require.resolve('./deltaCityCollector'),'utf8'),a=source.indexOf('  async function applySessionCookies('),b=source.indexOf('\n  async function pruneCollectorTabs',a);
 const fn=vm.runInNewContext('('+source.slice(a,b)+')',{require:key=>key==='./manifestStore'?{read:async()=>({nome:'fixture'})}:{assertJar:()=>true},accountLogin:'fixture'});
 let injected=0;const result=await fn({setCookie:async()=>injected++},[{name:'c_user',value:'fixture'},{name:'xs',value:'fixture-session'}]);assert.equal(injected,0);assert.equal(result.applied,0);
});
test('dashboard city fallback never reads or forwards manifest cookies',async()=>{
 const source=fs.readFileSync(require.resolve('./dashboard'),'utf8'),a=source.indexOf('async function execDeltaForceCityCollect('),b=source.indexOf('\nasync function ',a+1);assert.ok(a>0&&b>a);
 let reads=0,payload;
 const run=vm.runInNewContext('('+source.slice(a,b)+')',{require:key=>key==='./manifestStore'?{read:async()=>{reads++;return {cookies:[{name:'xs',value:'fixture-txt'}]}}}:key==='./deltaCityCollector'?{getDeltaCityCollector:async()=>({collectCityFromItemLink:async args=>{payload=args;return {ok:false,error:'fixture-end'}}})}:(()=>{throw Error('unexpected '+key)})(),Number,String,Math});
 await run({payload:{item_link:'https://www.facebook.com/marketplace/item/123/',account_login:'fixture'}});assert.equal(reads,0);assert.ok(payload);assert.deepEqual(Array.from(payload.session_cookies||[]),[]);
});
