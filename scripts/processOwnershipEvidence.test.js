'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{inspect}=require('./processOwnershipEvidence');
test('PID reuse is proven by executable or birth, never inferred from permission errors',()=>{
 const opts={platform:'win32',notAfter:10000,expectedNames:['node.exe']};
 for(const row of [null,{name:'svchost.exe',createdAt:1},{name:'node.exe',createdAt:12000}])assert.equal(inspect(632,{...opts,query:()=>row}).stale,true);
 for(const query of [()=>({name:'node.exe',createdAt:9999}),()=>({}),()=>{throw Error('access denied')}])assert.equal(inspect(632,{...opts,query}).stale,false);
 assert.equal(inspect(632,{...opts,platform:'linux',query:()=>null}).stale,false);
});
