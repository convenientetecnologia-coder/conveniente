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
