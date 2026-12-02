'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),id=require('./marketplaceIdentityState');
test('pending survives midnight and elapsed time; only the bound mature listing releases coverage',()=>{
 const now=Date.parse('2026-12-02T23:55:00-03:00'),man=id.submitted({}, {now,day:'2026-12-02'});
 assert(id.state(man,now+10*60000).pending);assert(id.state(man,now+72*3600000).pending);assert.equal(id.holdUntil(man),now+id.HOLD_MS);
 id.rememberProbe(man,{now:now+id.HOLD_MS,listingId:'123456789',title:'teste'});
 id.confirmClear(man,{now:now+id.HOLD_MS+id.PROBE_MIN_AGE_MS-1,listingId:'123456789'});assert(id.state(man).pending);
 id.confirmClear(man,{now:now+id.HOLD_MS+id.PROBE_MIN_AGE_MS,listingId:'999999999'});assert(id.state(man).pending);
 id.confirmClear(man,{now:now+id.HOLD_MS+id.PROBE_MIN_AGE_MS,listingId:'123456789'});assert.equal(id.state(man).pending,false);assert.equal(id.holdUntil(man),0);
});
test('new ID submission resets the probe and extends the actual 24 hour hold',()=>{
 const man=id.submitted({}, {now:1000,day:'2026-12-02'});id.rememberProbe(man,{now:1000+id.HOLD_MS,listingId:'123456'});
 assert(man.marketplaceIdentity.probe);id.submitted(man,{now:1000+id.HOLD_MS+3600000,day:'2026-12-03'});
 assert.equal(man.marketplaceIdentity.probe,null);assert.equal(man.robeCooldownUntil,1000+2*id.HOLD_MS+3600000);
});
test('missing, unloaded, foreign or unrelated listing and transport failures cannot clear the state',()=>{
 const probe={listingId:'123456',createdAt:1000},now=1000+id.PROBE_MIN_AGE_MS;
 for(const e of [null,{found:false},{found:true,listingId:'999999',ownListing:true,identityRequired:false,cardReady:true},{found:true,listingId:'123456',ownListing:false},{found:true,listingId:'123456',ownListing:true},{found:true,listingId:'123456',ownListing:true,identityRequired:false,cardReady:true,pending:true}])assert.equal(id.verdict(probe,e,now),'unknown');
 assert.equal(id.verdict(probe,{found:true,listingId:'123456',ownListing:true,identityRequired:false,cardReady:true},now),'clear');
 assert.equal(id.verdict(probe,{found:true,listingId:'123456',ownListing:true,identityRequired:true},now),'required');
});
test('migration preserves historic submission time and confirmed clear does not resurrect old markers',()=>{
 const man={accountFlags:{robeIdDocDoneAt:1000,robeIdDocDoneDay:'2026-12-01'}};assert.equal(id.state(man).holdUntil,1000+id.HOLD_MS);
 man.marketplaceIdentity={state:'clear',clearedAt:2000};assert.equal(id.state(man).pending,false);
});
