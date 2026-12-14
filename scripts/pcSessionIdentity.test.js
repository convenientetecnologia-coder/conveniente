'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(require.resolve('./pcSessionLogin'),'utf8');
function realClear(){const start=source.indexOf('async function clearFacebookSessionCookies('),end=source.indexOf('\nasync function markSessionRejected',start);return vm.runInNewContext('('+source.slice(start,end)+')',{require,Set,String});}
test('fresh credential login deletes only session cookies, keeping browser identity and other sites',async()=>{
 const records=['c_user','xs','datr','sb','fr','locale'].map(name=>({name,value:'fixture',domain:'.facebook.com',path:'/'}));
 records.push({name:'xs',value:'fixture',domain:'notfacebook.com',path:'/'});
 const deleted=[];await realClear()({cookies:async()=>records,deleteCookie:async c=>deleted.push(c)});
 assert.deepEqual([...new Set(deleted.map(c=>c.name))].sort(),['c_user','xs']);
 assert.equal(deleted.some(c=>c.domain==='notfacebook.com'),false);
 assert.equal(deleted.length,2);
});
test('session cleanup cannot mutate a browser without a healthy chair',async()=>{
 let reads=0,deletes=0;const page={browser:()=>({__ctCadastroProxy:{snapshot:()=>({healthy:false})}}),cookies:async()=>{reads++;return [{name:'xs',domain:'.facebook.com'}]},deleteCookie:async()=>deletes++};
 await assert.rejects(realClear()(page),/interaction_without_healthy_proxy_turn/);assert.equal(reads,0);assert.equal(deletes,0);
});
test('unconfirmed cookie enumeration or deletion remains a technical failure instead of silently proceeding to password',async()=>{
 await assert.rejects(realClear()({cookies:async()=>{throw Error('browser transport lost')}}),/browser transport lost/);
 await assert.rejects(realClear()({cookies:async()=>[{name:'xs',domain:'.facebook.com',path:'/'}],deleteCookie:async()=>{throw Error('delete not confirmed')}}),/delete not confirmed/);
});
