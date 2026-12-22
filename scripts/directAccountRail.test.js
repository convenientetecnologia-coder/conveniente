'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),{EventEmitter}=require('node:events');
function railModule(){const m=new Module(__filename,module);m.filename=__filename;m.paths=module.paths;m.require=n=>['./accountSecurityGate','./workAuthentication'].includes(n)?{assertAllowed:async()=>{},assertAuthenticated:async()=>{}}:n.startsWith('.')?require(path.resolve(__dirname,n)):require(n);m._compile(fs.readFileSync(path.join(__dirname,'directAccountRail.js'),'utf8'),__filename);return m.exports;}
function fixture(){
 const browser=new EventEmitter(),page=new EventEmitter();browser.isConnected=()=>true;browser.process=()=>({pid:1,spawnargs:['--no-proxy-server']});browser.pages=async()=>[page];page.isClosed=()=>false;page.browser=()=>browser;
 const session=require('./accountDirectSession').install(browser,'account',{config:{virtus:{sessionRhythm:{enabled:true}}}});
 return {browser,page,session};
}
test('native direct rail uses exactly the retained page, creates no proxy/Chrome/tab and does not accept HTTP 200 alone',async()=>{
 const {browser,page,session}=fixture();let now=0;
 const rail=await railModule().open({nome:'account',browser,batchSize:2,clock:()=>now,sleep:async ms=>{now+=ms;}});
 assert.equal(rail.direct,true);assert.equal(rail.workPage,page);assert.equal(rail.primaryWorkPage,page);
 rail.beginPublication(1);await rail.armAndProve(page);await rail.markPublishClick();
 const request={url:()=> 'https://www.facebook.com/api/graphql/',method:()=> 'POST',headers:()=>({}),postData:()=> 'fb_api_req_friendly_name=CometMarketplaceListingCreateMutation'};
 page.emit('request',request);page.emit('response',{request:()=>request,status:()=>200,text:async()=>JSON.stringify({data:null})});page.emit('requestfinished',request);
 await new Promise(r=>setImmediate(r));assert.equal((await rail.waitPublishTransport()).ok,false);
 assert.throws(()=>rail.beginPublication(2),/stage_invalid/);
 await rail.armAndProve(page); // The same observer cannot manufacture a listing ID.
 page.emit('response',{request:()=>request,status:()=>200,text:async()=>JSON.stringify({data:{marketplace_listing_create:{marketplace_listing:{id:'12345678901'}}}})});
 await new Promise(r=>setImmediate(r));const proof=await rail.waitPublishTransport();assert.equal(proof.ok,true);assert.equal(proof.provider,'direct');
 await rail.confirmPublication();rail.beginPublication(2);assert.equal((await rail.waitPublishTransport()).ok,false,'old listing evidence cannot confirm another item');
 await rail.destroy();assert.equal(browser.isConnected(),true);assert.equal(page.isClosed(),false);assert.equal(session.ui.workActive(),false);assert.equal(browser.__ctRobeRail,undefined);
 for(const event of ['request','response','requestfinished','requestfailed'])assert.equal(page.listenerCount(event),0);
});
test('direct installation refuses a proxy process and refuses mixing another account into the principal tab',async()=>{
 const b=new EventEmitter();b.__ctVirtusProxy={};assert.throws(()=>require('./accountDirectSession').install(b,'a',{config:{virtus:{sessionRhythm:{enabled:true}}}}),/requires_direct_browser/);
 const f=fixture();assert.throws(()=>require('./accountDirectSession').install(f.browser,'other',{config:{virtus:{sessionRhythm:{enabled:true}}}}),/account_mismatch/);
});
test('actual Robe publication branch never classifies a direct confirmation failure as unavailable proxy',async()=>{
 const vm=require('node:vm'),source=fs.readFileSync(path.join(__dirname,'robe.js'),'utf8');
 const start=source.indexOf('  if (rail && flowRes && flowRes.publishClicked'),end=source.indexOf('  if (rail && rail.backToDirect)',start);
 assert(start>0&&end>start);
 for(const confirmed of [true,false]){
  const rail={direct:true,withStage:true,waitPublishTransport:async()=>({ok:confirmed}),backToDirect:async()=>{}};
  const result=await vm.runInNewContext('(async()=>{'+source.slice(start,end)+'})()',{
   rail,flowRes:{publishClicked:true},proved:{ok:true},publishByteBaseline:0,gql:{wait:async()=>null,cleanup(){}},
   sleep:async()=>{},page:{},titulo:'title',nome:'account',stepLog:{appendJSONL(){}},resolveCurrentPublication:async()=>confirmed?{listingId:'12345678901',confirmation:'graphql_creation'}:null
  });
  assert.equal(result.ok,confirmed);assert.equal(result.proxySent,false);
  if(!confirmed){assert.equal(result.proxyRequired,false);assert.equal(result.stopAttempt,true);assert.equal(result.reason,'publish_native_unconfirmed');}
 }
});
test('actual publication branch recovers a late creation proof on the third read without submitting again',async()=>{
 const vm=require('node:vm'),source=fs.readFileSync(path.join(__dirname,'robe.js'),'utf8');
 const start=source.indexOf('  if (rail && flowRes && flowRes.publishClicked'),end=source.indexOf('  if (rail && rail.backToDirect)',start);
 let reads=0;const events=[];
 const rail={direct:true,withStage:true,waitPublishTransport:async()=>({transportOk:true,creationConfirmed:++reads>=3}),backToDirect:async()=>{}};
 const result=await vm.runInNewContext('(async()=>{'+source.slice(start,end)+'})()',{
  rail,flowRes:{publishClicked:true},proved:{ok:true},publishByteBaseline:0,gql:{wait:async()=>null,cleanup(){}},
  sleep:async()=>{},page:{},titulo:'title',nome:'account',stepLog:{appendJSONL:(_a,_b,row)=>events.push(row)},
  resolveCurrentPublication:async(_p,_t,_g,tr)=>tr.creationConfirmed?{listingId:'12345678901',confirmation:'graphql_transport'}:null
 });
 assert.equal(reads,3);assert.equal(result.ok,true);assert.equal(events.filter(e=>e.step==='publish_confirmation_retry').length,2);
 assert.equal(events.find(e=>e.step==='publish_direct_evidence').ok,true);
});
