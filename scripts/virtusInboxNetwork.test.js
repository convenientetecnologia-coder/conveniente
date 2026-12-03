'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events'),{describe,observe}=require('./virtusInboxNetwork');
test('pending diagnostics contain operation name and HTTP phase without cookies, variables or URL queries',()=>{
 let now=100;const page=new EventEmitter(),read=observe(page,{clock:()=>now}),req={url:()=> 'https://www.facebook.com/api/graphql/?secret=not-logged',postData:()=> 'fb_api_req_friendly_name=InboxQuery&variables=private-data',method:()=> 'POST',resourceType:()=> 'fetch'};
 page.emit('request',req);now+=250;assert.equal(read()[0].name,'InboxQuery');assert.equal(read()[0].ageMs,250);assert.equal(page.__ctVirtusPendingInbox.size,1);
 page.emit('response',{request:()=>req,status:()=>200,headers:()=>({'content-type':'multipart/mixed'})});assert.equal(read()[0].contentType,'multipart/mixed');assert.equal(page.__ctVirtusPendingInbox.size,1);
 assert.equal(JSON.stringify(read()).includes('private-data'),false);assert.equal(JSON.stringify(read()).includes('not-logged'),false);
 page.emit('requestfinished',req);assert.deepEqual(read(),[]);assert.equal(page.__ctVirtusPendingInbox.size,0);
 assert.equal(describe({url:()=> 'https://example.com/api/graphql'}),null);
});
