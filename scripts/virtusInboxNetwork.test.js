'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events'),{describe,observe}=require('./virtusInboxNetwork');

test('known auxiliary operations cannot hold a complete inbox for hours; unknown and message queries still block',()=>{
 let now=100;const page=new EventEmitter(),read=observe(page,{clock:()=>now}),req=name=>({url:()=> 'https://www.facebook.com/api/graphql/',postData:()=> 'fb_api_req_friendly_name='+name});
 for(const name of ['FBScreenTimeLogger_syncMutation','MWQuickPromotionThreadlistBannerQuery','usePseudoBlockedUserInterstitialF3Query'])page.emit('request',req(name));
 now=7200100;const n=read.network(now-1000);assert.equal(n.pending,0);assert.equal(n.rawPending,3);assert.equal(n.completedMessagingAt,0);assert.equal(n.ignoredRequests.length,3);assert.ok(n.ignoredRequests.every(r=>r.reason==='auxiliary_non_inbox_query'));
 const message=req('MWInboxInitialQuery'),unknown=req('UnknownAccountStateQuery');page.emit('request',message);page.emit('request',unknown);assert.equal(read.network(now-1000).pending,2);
 page.emit('requestfailed',message);assert.equal(read.network(now-1000).pending,1);
});
test('pending diagnostics contain operation name and HTTP phase without cookies, variables or URL queries',()=>{
 let now=100;const page=new EventEmitter(),read=observe(page,{clock:()=>now}),req={url:()=> 'https://www.facebook.com/api/graphql/?secret=not-logged',postData:()=> 'fb_api_req_friendly_name=InboxQuery&variables=private-data',method:()=> 'POST',resourceType:()=> 'fetch'};
 page.emit('request',req);now+=250;assert.equal(read()[0].name,'InboxQuery');assert.equal(read()[0].ageMs,250);assert.equal(page.__ctVirtusPendingInbox.size,1);
 page.emit('response',{request:()=>req,status:()=>200,headers:()=>({'content-type':'multipart/mixed'})});assert.equal(read()[0].contentType,'multipart/mixed');assert.equal(page.__ctVirtusPendingInbox.size,1);
 assert.equal(JSON.stringify(read()).includes('private-data'),false);assert.equal(JSON.stringify(read()).includes('not-logged'),false);
 page.emit('requestfinished',req);assert.deepEqual(read(),[]);assert.equal(page.__ctVirtusPendingInbox.size,0);
 assert.equal(describe({url:()=> 'https://example.com/api/graphql'}),null);
});

test('fresh finished messaging response permits persistent streams but never unresolved finite or unacknowledged queries',()=>{
 let now=100;const page=new EventEmitter(),read=observe(page,{clock:()=>now});
 const request=(name)=>({url:()=> 'https://www.facebook.com/api/graphql/',postData:()=> 'fb_api_req_friendly_name='+name});
 const respond=(r,type='application/json',cached=false)=>page.emit('response',{request:()=>r,status:()=>200,headers:()=>({'content-type':type}),fromCache:()=>cached});
 const stream=request('MWInboxLiveQuery'),background=request('CometNotificationsQuery'),unknown=request('UnknownQuery');
 for(const r of [stream,background,unknown])page.emit('request',r);respond(stream,'multipart/mixed');respond(background);respond(unknown);
 assert.equal(read.network(50).pending,3);
 const completed=request('MWInboxInitialQuery');page.emit('request',completed);respond(completed);now=200;page.emit('requestfinished',completed);
 assert.equal(read.network(50).pending,1);assert.equal(read.network(50).rawPending,3);assert.equal(page.__ctVirtusPendingInbox.size,3);
 page.emit('requestfinished',unknown);assert.equal(read.network(50).pending,0);
 assert.equal(read.network(201).pending,2);
 const missingHeaders=request('MWInboxLiveQuery');page.emit('request',missingHeaders);assert.equal(read.network(50).pending,1);
});

test('cache, failed request or unrelated completed query never proves a fresh messaging sync',()=>{
 const page=new EventEmitter(),read=observe(page,{clock:()=>100}),req=name=>({url:()=> 'https://www.facebook.com/api/graphql/',postData:()=> 'fb_api_req_friendly_name='+name});
 const stream=req('MWInboxLiveQuery');page.emit('request',stream);page.emit('response',{request:()=>stream,status:()=>200,headers:()=>({'content-type':'multipart/mixed'})});
 for(const [name,cached,failed]of [['MWInboxInitial',true,false],['MWInboxInitial',false,true],['CometNotificationsQuery',false,false]]){
  const r=req(name);page.emit('request',r);page.emit('response',{request:()=>r,status:()=>200,headers:()=>({}),fromCache:()=>cached});page.emit(failed?'requestfailed':'requestfinished',r);assert.equal(read.network(50).pending,1);
 }
});

test('finishing an old buffered response after reconnect is not a new messaging response',()=>{
 let now=100;const page=new EventEmitter(),read=observe(page,{clock:()=>now}),req=()=>({url:()=> 'https://www.facebook.com/api/graphql/',postData:()=> 'fb_api_req_friendly_name=MWInboxQuery'});
 const stream=req(),old=req();for(const r of [stream,old]){page.emit('request',r);page.emit('response',{request:()=>r,status:()=>200,headers:()=>({'content-type':'multipart/mixed'})})}
 now=200;page.emit('requestfinished',old);assert.equal(read.network(150).pending,1);
});

test('orphan request from a prior chair cannot block a fresh completed inbox sync forever',()=>{
 let now=100;const page=new EventEmitter(),read=observe(page,{clock:()=>now}),req=name=>({url:()=> 'https://www.facebook.com/api/graphql/',postData:()=> 'fb_api_req_friendly_name='+name});
 const orphan=req('MWChatViewerChatVisibilityHookQuery');page.emit('request',orphan);now=200;
 assert.equal(read.network(150).pending,1);
 const current=req('MWInboxInitialQuery');page.emit('request',current);page.emit('response',{request:()=>current,status:()=>200,headers:()=>({})});page.emit('requestfinished',current);
 const state=read.network(150);assert.equal(state.pending,0);assert.equal(state.rawPending,1);assert.equal(state.ignoredRequests[0].reason,'previous_connection_request');
 const waiting=req('MWInboxOtherQuery');page.emit('request',waiting);assert.equal(read.network(150).pending,1);
});
