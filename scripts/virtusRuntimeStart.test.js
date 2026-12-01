'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{observe}=require('./virtusRuntimeStart');
test('failed start frees its controller so existing reconciler can retry',async()=>{
 const browser={},started=Promise.reject(Error('carrier_unavailable')),ctrl={browser,virtus:started,trabalhando:true,_deltaRunnerResolved:{old:true}};let failure;
 await observe(started,{current:()=>ctrl,browser,onFailure:e=>failure=e.message});
 assert.equal(ctrl.virtus,null);assert.equal(ctrl.trabalhando,false);assert.equal(ctrl._deltaRunnerResolved,null);assert.equal(failure,'carrier_unavailable');
 const runner={stop(){}},retry=Promise.resolve(runner);ctrl.virtus=retry;
 await observe(retry,{current:()=>ctrl,browser});assert.equal(ctrl._deltaRunnerResolved,runner);
});
test('obsolete failure cannot clear a newer runner',async()=>{
 const browser={},replacement={},started=Promise.reject(Error('old')),ctrl={browser,virtus:replacement,trabalhando:true};
 await observe(started,{current:()=>ctrl,browser,onFailure:()=>assert.fail('obsolete failure')});
 assert.equal(ctrl.virtus,replacement);assert.equal(ctrl.trabalhando,true);
});
test('obsolete success cannot overwrite replacement browser runner',async()=>{
 const browser={},started=Promise.resolve({old:true}),currentRunner={},ctrl={browser:{},virtus:started,_deltaRunnerResolved:currentRunner};
 await observe(started,{current:()=>ctrl,browser,onReady:()=>assert.fail('obsolete ready')});
 assert.equal(ctrl._deltaRunnerResolved,currentRunner);
});
test('reconciler wrapper promise still resolves the current owned runner',async()=>{
 const browser={},owner={},runner={stop(){}},started=Promise.resolve(runner),ctrl={browser,virtus:started.then(x=>x),owner};
 await observe(started,{current:()=>ctrl,browser,owns:c=>c.owner===owner&&!!c.virtus});
 assert.equal(ctrl._deltaRunnerResolved,runner);
});
