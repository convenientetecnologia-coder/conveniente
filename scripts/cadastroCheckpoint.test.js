'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{settle}=require('./cadastroCheckpoint');
const gate=reason=>({best:{reason},bestPage:'fixture'});
test('a checkpoint route waits for its actual UI instead of aborting on the URL',async()=>{
 let time=0,reads=0,health=0;
 const result=await settle({initial:gate('url_checkpoint'),scan:async()=>++reads<3?gate('url_checkpoint'):gate('checkpoint_captcha'),assertHealthy:async()=>health++,now:()=>time,sleep:async ms=>time+=ms});
 assert.equal(result.best.reason,'checkpoint_captcha');assert.equal(reads,3);assert.equal(health,3);
});
test('unknown checkpoint stays unknown at the deadline; no invented captcha',async()=>{
 let time=0;const result=await settle({initial:gate('url_checkpoint'),scan:async()=>gate('url_checkpoint'),now:()=>time,sleep:async ms=>time+=ms,maxMs:5000});
 assert.equal(time,5000);assert.equal(result.best.reason,'url_checkpoint');
});
test('a redirect out of checkpoint proceeds; lost connectivity propagates as a technical failure',async()=>{
 assert.equal((await settle({initial:gate('url_checkpoint'),scan:async()=>({best:null}),sleep:async()=>{}})).best,null);
 await assert.rejects(settle({initial:gate('url_checkpoint'),scan:async()=>gate('checkpoint_captcha'),assertHealthy:async()=>{throw Error('cadastro_proxy_transport_lost')}}),/transport_lost/);
});
