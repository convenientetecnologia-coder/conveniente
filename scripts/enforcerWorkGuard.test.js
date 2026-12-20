'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{mayNavigate}=require('./enforcerWorkGuard');
test('an enforcer never owns a page during route, reply, work rail, send lock or quarantine',()=>{
 const b={},p={browser:()=>b};assert.equal(mayNavigate(p),true);
 for(const [key,value] of [['__ctVirtusNavigation',{active:true}],['__ctIsolatedFlow',{}],['__ctRobeRail',{}],['_sendLock',{active:true}],['__ctAccountQuarantine',{until:Date.now()+1e6}]]){b[key]=value;assert.equal(mayNavigate(p),false,key);delete b[key];}
 p.__virtusDeltaReplyInFlight=true;assert.equal(mayNavigate(p),false);delete p.__virtusDeltaReplyInFlight;
 b.__ctVirtusRouteRunner={getQueueDepth:()=>1};assert.equal(mayNavigate(p),false);
});
