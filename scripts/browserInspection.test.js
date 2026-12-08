'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{inspect}=require('./browserInspection');
test('inspection borrows a proven chair and never authenticates or mutates flags',async()=>{
 let health=0,reads=0,shots=0,turns=0;const page={url:()=> 'https://www.facebook.com/messages/',evaluate:async()=>{reads++;return {path:'/messages/'}},screenshot:async()=>{shots++;return Buffer.from('jpeg')}};
 const browser={isConnected:()=>true,pages:async()=>[page],__ctVirtusProxy:{snapshot:()=>({state:'online'}),turn:{lease:{snapshot:()=>({healthy:true})}},run:()=>{turns++;throw Error('second chair')}}};
 const out=await inspect({browser,assertHealthy:()=>health++});assert.equal(out.inspection,true);assert.equal(health,3);assert.equal(reads,1);assert.equal(shots,1);assert.equal(turns,0);
});
test('offline inspection requests an operator chair and does not mark an inbox check',async()=>{
 let args;const page={url:()=> 'https://www.facebook.com/messages/',evaluate:async()=>({}),screenshot:async()=>Buffer.from('jpeg')};
 const browser={isConnected:()=>true,pages:async()=>[page],__ctVirtusProxy:{snapshot:()=>({state:'offline'}),run:async(...a)=>{args=a;return a[1]()}}};
 const result=await inspect({browser,assertHealthy:()=>{}});assert.equal(result.inspection,true);assert.equal(args[0],'human');assert.equal(args[2].readOnly,true);assert.equal(result.readConfirmed,undefined);
});
test('lost chair prevents both DOM and screenshot capture',async()=>{
 let touched=0;const page={url:()=> 'https://www.facebook.com/messages/',evaluate:async()=>touched++,screenshot:async()=>touched++};
 const browser={isConnected:()=>true,pages:async()=>[page],__ctVirtusProxy:{snapshot:()=>({state:'online'}),turn:{lease:{snapshot:()=>({healthy:true})}}}};
 await assert.rejects(inspect({browser,assertHealthy:()=>{throw Error('offline')}}),/offline/);assert.equal(touched,0);
});
