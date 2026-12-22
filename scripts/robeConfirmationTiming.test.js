'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),{EventEmitter}=require('node:events');
const source=fs.readFileSync(path.join(__dirname,'robe.js'),'utf8');
test('settled indeterminate watcher cannot compress five passive checks into milliseconds',async()=>{
 const start=source.indexOf('  if (rail && flowRes && flowRes.publishClicked'),end=source.indexOf('  if (rail && rail.backToDirect)',start);
 for(const recoverAt of [3,Infinity]){
  let now=0,reads=0;const waits=[],events=[];
  const rail={direct:true,withStage:true,waitPublishTransport:async()=>({transportOk:true,creationConfirmed:++reads>=recoverAt}),backToDirect:async()=>{}};
  const result=await vm.runInNewContext('(async()=>{'+source.slice(start,end)+'})()',{
   rail,flowRes:{publishClicked:true},proved:{ok:true},publishByteBaseline:0,
   gql:{wait:async()=>({indeterminate:true,creationAcknowledged:false}),cleanup(){}},
   Date:{now:()=>now},sleep:async ms=>{waits.push(ms);now+=ms;},
   page:{},titulo:'title',nome:'account',stepLog:{appendJSONL:(_a,_b,row)=>events.push(row)},
   resolveCurrentPublication:async(_p,_t,_g,tr)=>tr.creationConfirmed?{listingId:'12345678901',confirmation:'graphql_transport'}:null
  });
  assert.equal(reads,recoverAt===Infinity?5:3);
  assert.equal(now,recoverAt===Infinity?60000:30000);
  assert.deepEqual(waits,Array(recoverAt===Infinity?4:2).fill(15000));
  assert.equal(result.ok,recoverAt!==Infinity);
  if(recoverAt===Infinity)assert.equal(result.publicationUncertain,true);
 }
});

test('GraphQL watcher can recover from one unreadable body using a later valid creation response',async()=>{
 const start=source.indexOf('function setupGraphqlPublishWatcher('),end=source.indexOf('// SUBSTITUI publicarEFechar5s!',start);
 const factory=vm.runInNewContext(source.slice(start,end)+';setupGraphqlPublishWatcher',{
  URL,Set,Map,Promise,setTimeout,clearTimeout,PUBLISH_RESPONSE_READ_TIMEOUT_MS:25000,
  require:n=>require(path.resolve(__dirname,n))
 });
 const page=new EventEmitter();page.__ctRobePublishManifest={available:true,listingIds:[]};
 const watcher=factory(page);watcher.arm();
 const request=()=>({url:()=> 'https://www.facebook.com/api/graphql/',method:()=> 'POST',headers:()=>({}),postData:()=> 'fb_api_req_friendly_name=CometMarketplaceListingCreateMutation'});
 try{
  const bad=request();page.emit('request',bad);page.emit('response',{request:()=>bad,status:()=>200,text:async()=>{throw Error('body unavailable')}});
  await new Promise(r=>setImmediate(r));assert.equal(watcher.peek().indeterminate,true);
  const good=request();page.emit('request',good);page.emit('response',{request:()=>good,status:()=>200,text:async()=>JSON.stringify({data:{marketplace_listing_create:{marketplace_listing:{id:'12345678901'}}}})});
  await new Promise(r=>setImmediate(r));
  const result=await watcher.wait(5);assert.equal(result.ok,true);assert.deepEqual(Array.from(result.listingIds),['12345678901']);
 }finally{watcher.cleanup();}
});
