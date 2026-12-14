'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const src=fs.readFileSync(require.resolve('./browser'),'utf8');
function inject(){const a=src.indexOf('async function injectCookies('),b=src.indexOf('\n}',a)+2;return vm.runInNewContext('('+src.slice(a,b)+')',{require:()=>({cookieLoginEnabled:()=>true}),process:{env:{}},logger:{},Number,String,Array});}
test('cookie injection reports actual applied count and propagates failure',async()=>{
 let applied=0;const cookies=[{name:'c_user',value:'fixture',domain:'.facebook.com'}];
 const out=await inject()({setCookie:async(...args)=>applied=args.length},cookies);assert.equal(out.applied,1);assert.equal(applied,1);
 assert.equal((await inject()({},[])).applied,0);
 await assert.rejects(inject()({setCookie:async()=>{throw Error('transport failed')}},cookies),/transport failed/);
});
test('the legacy Robe wipe cannot erase persistent cookies or storage',()=>{
 let removed=0;const a=src.indexOf('function wipeRobeSiteData('),b=src.indexOf('\nfunction releaseProfileLocks',a);
 const wipe=vm.runInNewContext('('+src.slice(a,b)+')',{path:require('node:path'),fs:{existsSync:()=>true,rmSync:()=>removed++},String});
 wipe('synthetic-account-only');assert.equal(removed,0);
});
