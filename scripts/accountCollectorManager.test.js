'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {create}=require('./accountCollectorManager');
test('collector has one live account context, closes before switching, and reuses the same account',async()=>{
 const events=[];let live=0,max=0;
 const m=create({factory:async owner=>{live++;max=Math.max(max,live);events.push('open:'+owner);return {collectCityFromItemLink:async args=>{assert.equal(owner,args.account_login);events.push('collect:'+owner);return {ok:true,cidade:'fixture'}},shutdown:async()=>{events.push('close:'+owner);live--}}}});
 const a={account_login:'account-a'},b={account_login:'account-b'};
 await Promise.all([m.collectCityFromItemLink(a),m.collectCityFromItemLink(a),m.collectCityFromItemLink(b),m.collectCityFromItemLink(a)]);
 assert.equal(max,1);assert.deepEqual(events,['open:account-a','collect:account-a','collect:account-a','close:account-a','open:account-b','collect:account-b','close:account-b','open:account-a','collect:account-a']);await m.shutdown();assert.equal(live,0);
});
test('missing owner, shutdown and failed context switch cannot fall back to a shared profile',async()=>{
 let opened=0;const m=create({factory:async()=>{opened++;return {shutdown:async()=>{throw Error('close unconfirmed')},collectCityFromItemLink:async()=>({ok:true})}}});
 await assert.rejects(m.collectCityFromItemLink({}),/city_collector_account_required/);assert.equal(opened,0);
 await m.collectCityFromItemLink({account_login:'account-a'});await assert.rejects(m.collectCityFromItemLink({account_login:'account-b'}),/close unconfirmed/);assert.equal(opened,1);
});
