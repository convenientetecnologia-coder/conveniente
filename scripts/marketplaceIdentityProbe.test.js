'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{read}=require('./marketplaceIdentityProbe'),{PROBE_MIN_AGE_MS}=require('./marketplaceIdentityState');
const probe={listingId:'123456789',createdAt:1000};
function fixture(samples){let time=1000+PROBE_MIN_AGE_MS,index=0;return {now:()=>time,sleep:async ms=>time+=ms,maxMs:6000,readData:async()=>null,readCard:async()=>samples[Math.min(index++,samples.length-1)]};}
const card={found:true,ownListing:true,listingId:probe.listingId,identityRequired:false,cardReady:true};
test('slow loading requires positive exact-card evidence stable across reads',async()=>{
 const r=await read({},probe,fixture([{found:false},{...card,pending:true},card,card,card]));assert.equal(r.decision,'clear');
});
test('loss of evidence, another listing and unresolved review never clear the account',async()=>{
 for(const sample of [{found:false},{...card,listingId:'999999999'},{...card,cardReady:false},{...card,pending:true},{...card,duplicate:true}])assert.equal((await read({},probe,fixture([sample]))).decision,'unknown');
});
test('identity requirement on the exact probe requests the ID flow, without declaring success',async()=>{
 assert.equal((await read({},probe,fixture([{...card,identityRequired:true}]))).decision,'required');
});
test('passive seller data can confirm a live owned listing but cannot infer approval from HTTP success',async()=>{
 const f=fixture([{found:false}]);f.readData=async()=>({found:true,ownListing:true,listingId:probe.listingId,active:true,source:'seller_listing_data'});
 assert.equal((await read({},probe,f)).decision,'clear');
 const bad=fixture([{found:false}]);bad.readData=async()=>({found:true,ownListing:true,listingId:probe.listingId,status:200});assert.equal((await read({},probe,bad)).decision,'unknown');
});

test('SPA missing evidence refreshes once and waits for stable current seller evidence',async()=>{
 const f=fixture([{found:false}]);let refreshed=0;f.maxMs=16000;
 f.readData=async()=>refreshed?{found:true,ownListing:true,listingId:probe.listingId,active:true,source:'seller_listing_data'}:{found:false};
 f.recover=async()=>refreshed++;
 const result=await read({},probe,f);assert.equal(result.decision,'clear');assert.equal(refreshed,1);assert.equal(result.reloaded,true);
});
test('a current explicit ID requirement overrides an optimistic visible card',async()=>{
 const f=fixture([card]);f.readData=async()=>({...card,identityRequired:true,source:'seller_listing_data'});
 assert.equal((await read({},probe,f)).decision,'required');
});
test('unknown evidence reports its exact cause and never clears just because refresh completed',async()=>{
 const f=fixture([{found:false,reason:'exact_seller_card_not_loaded',matchedLinks:0}]);f.maxMs=13000;let count=0;f.recover=async()=>count++;
 const result=await read({},probe,f);assert.equal(count,1);assert.equal(result.decision,'unknown');assert.equal(result.reason,'exact_seller_card_not_loaded');
});
