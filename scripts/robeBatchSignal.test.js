'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const signal=require('./robeBatchSignal'),rest=require('./accountNetworkRest');
function fixture(){const now=1797870000000,browser=new EventEmitter(),page=new EventEmitter(),cdp=new EventEmitter(),calls=[],events=[];browser.isConnected=()=>true;page.target=()=>({createCDPSession:async()=>cdp});cdp.send=async(method)=>{calls.push(method);return{body:'message'}};cdp.detach=async()=>calls.push('detach');const valid={operation:'insertMessage',thread_key:'123',message_text:'New customer message',sender_id:'222',account_user_id:'111',message_at:now};return{browser,page,cdp,calls,events,now,valid};}
test('passive CDP only flags a real new inbound, without navigation, ingestion or sends',async()=>{
 const f=fixture();const h=await signal.attach({...f,account:'account',owner:'111',clock:()=>f.now,parseWs:()=>[f.valid],parseHttp:()=>[],onEvent:e=>f.events.push(e)});
 try{f.cdp.emit('Network.webSocketFrameReceived',{response:{payloadData:'frame'}});assert.equal(signal.pending(f.browser),true);assert.deepEqual(f.calls,['Network.enable']);assert.equal(f.events.length,1);f.cdp.emit('Network.webSocketFrameReceived',{response:{payloadData:'same'}});assert.equal(f.events.length,1);}finally{await h.dispose();assert.equal(f.cdp.listenerCount('Network.webSocketFrameReceived'),0)}
});
test('own messages, old history, snippets, missing sender and missing timestamp never stop the batch',()=>{
 const f=fixture();for(const patch of [{sender_id:'111'},{message_at:f.now-60000},{operation:'updateThreadSnippet'},{sender_id:'',account_user_id:''},{message_at:0}])assert.equal(signal.isInbound({...f.valid,...patch},'111',f.now,f.now),false);
});
test('direct reopening is barred for 60-180s from confirmed close, and the deadline survives restart',async()=>{
 for(const [i,random,delay]of [[1,()=>0,60000],[2,()=>0.5,120000],[3,()=>0.999999,180000]]){
  const f=fixture(),account='account'+i;signal.begin(f.browser,account,{clock:()=>f.now});f.browser.__ctRobeBatchSignal.inboundDuringBatch=true;let manifest={};const store={update:async(_n,fn)=>fn(manifest)};
  await assert.rejects(rest.afterClosed(account,f.browser,{store,clock:()=>f.now,random}),/requires_closed/);f.browser.isConnected=()=>false;
  const d=await rest.afterClosed(account,f.browser,{store,clock:()=>f.now,random});assert.equal(d.delayMs,delay);assert.throws(()=>rest.assertAllowed(manifest,account,f.now+delay-1),/direct_network_rest/);assert.doesNotThrow(()=>rest.assertAllowed(manifest,account,f.now+delay));
  assert.throws(()=>rest.assertAllowed(JSON.parse(JSON.stringify(manifest)),'restarted',f.now+delay-1),/direct_network_rest/);
 }
});
test('a completed batch without inbound does not acquire a new network-rest hold',async()=>{
 const f=fixture();f.browser.isConnected=()=>false;assert.equal(await rest.afterClosed('no-inbound',f.browser,{store:{update(){throw Error('must_not_write')}}}),null);
});
test('concurrent ear attachments share one CDP listener and HTTP observation reads only an already completed body',async()=>{
 const f=fixture();let sessions=0;f.page.target=()=>({createCDPSession:async()=>{sessions++;return f.cdp}});
 const options={...f,account:'http-account',owner:'111',clock:()=>f.now,parseWs:()=>[],parseHttp:()=>[f.valid]};
 const [a,b]=await Promise.all([signal.attach(options),signal.attach(options)]);assert.equal(a,b);assert.equal(sessions,1);
 f.cdp.emit('Network.responseReceived',{requestId:'existing',response:{url:'https://www.facebook.com/api/graphql/',status:200}});assert.equal(signal.pending(f.browser),false);
 f.cdp.emit('Network.loadingFinished',{requestId:'existing',encodedDataLength:100});await new Promise(setImmediate);assert.equal(signal.pending(f.browser),true);assert.deepEqual(f.calls,['Network.enable','Network.getResponseBody']);await a.dispose();
});
test('the worker routes every account-work ear to signal-only mode before the normal ingest bootstrap',async()=>{
 const fs=require('node:fs'),vm=require('node:vm'),source=fs.readFileSync(require.resolve('./worker'),'utf8'),start=source.indexOf('async function __deltaAttachCdpEar('),end=source.indexOf('  if (!__deltaIsHostBootReady())',start);
 const f=fixture();f.browser.__ctNetworkPurpose='account-work';f.valid.message_at=Date.now();
 const run=vm.runInNewContext(source.slice(start,end)+"throw Error('direct_ingest_must_not_start');}\n__deltaAttachCdpEar",{controllers:new Map([['account',{browser:f.browser,deltaAccountUserId:'111'}]]),_shuttingDown:false,manifestStore:{read:async()=>({cookies:[]})},require:n=>{assert.equal(n,'./robeBatchSignal');return signal},__deltaDecodeWebSocketPayload:x=>x,__deltaExtractInnerPayload:x=>x,__deltaExtractWsMessageEventsUniversal:()=>[f.valid],__deltaExtractHttpMessageEvents:()=>[],provisionAudit:{append(){}},Date:{now:()=>f.now}});
 const handle=await run('account',f.page);f.cdp.emit('Network.webSocketFrameReceived',{response:{payloadData:'data'}});assert.equal(signal.pending(f.browser),true);await handle.dispose();
});
