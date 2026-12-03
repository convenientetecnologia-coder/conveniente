'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),id=require('./marketplaceIdentityState');
test('ID persists through midnight, pauses for 24h and needs two confirmed postings separated by the normal cooldown',()=>{
 const at=Date.parse('2026-12-02T23:55:00-03:00'),man=id.submitted({}, {now:at,day:'2026-12-02'});
 assert(id.state(man,at+10*60000).pending);assert.equal(id.holdUntil(man),at+id.HOLD_MS);
 const first=at+id.HOLD_MS;man.lastRobeSubmission={confirmedAt:first};id.rememberRecoveryPost(man,{now:first});
 assert.deepEqual(man.marketplaceIdentity.recoveryPost,{at:first});
 assert.equal(id.readyToRecheck(man,first+150*60000),false);
 man.lastRobeSubmission={confirmedAt:first+99*60000};assert.equal(id.readyToRecheck(man,first+99*60000),false);
 man.lastRobeSubmission={confirmedAt:first+120*60000};assert(id.readyToRecheck(man,first+120*60000));
 id.confirmDateClear(man,{now:first+120*60000,days:['2026-12-04'],listReady:true,noAction:true});
 assert.equal(id.state(man).pending,false);assert.equal(man.marketplaceIdentity.clearEvidence.source,'seller_date_scan');
});
test('no listing ID or exact title is required, and old probe records migrate by time only',()=>{
 const man={marketplaceIdentity:{state:'pending',submittedAt:1000,probe:{listingId:'no-longer-loadable',createdAt:1000+id.HOLD_MS}},lastRobeSubmission:{confirmedAt:1000+id.HOLD_MS+120*60000}};
 assert(id.readyToRecheck(man,man.lastRobeSubmission.confirmedAt));
 id.confirmDateClear(man,{now:man.lastRobeSubmission.confirmedAt,days:['2026-12-03'],listReady:true,noAction:true});
 assert.equal(id.state(man).pending,false);assert.equal(man.marketplaceIdentity.probe,undefined);
});
test('an unloaded list, missing publication, clock alone or continued action never clears the account',()=>{
 const man=id.submitted({}, {now:1000}),first=1000+id.HOLD_MS;
 id.rememberRecoveryPost(man,{now:first});assert.equal(id.recoveryPost(man,first),null);
 man.lastRobeSubmission={confirmedAt:999};id.rememberRecoveryPost(man,{now:first});assert.equal(id.recoveryPost(man,first),null);
 man.lastRobeSubmission={confirmedAt:first};id.rememberRecoveryPost(man,{now:first});
 man.lastRobeSubmission={confirmedAt:first+120*60000};
 for(const proof of [{listReady:false,noAction:true},{listReady:true,noAction:false},{listReady:true}]){
  id.confirmDateClear(man,{now:first+120*60000,days:['2026-12-03'],...proof});assert(id.state(man).pending);
 }
 id.required(man,{now:first+120*60000});id.submitted(man,{now:first+120*60000});
 assert.equal(man.marketplaceIdentity.recoveryPost,null);assert.equal(man.robeCooldownUntil,first+120*60000+id.HOLD_MS);
});
test('migration preserves actual historic submission time; a confirmed release never resurrects old daily flags',()=>{
 const man={accountFlags:{robeIdDocDoneAt:1000,robeIdDocDoneDay:'2026-12-01'}};
 assert.equal(id.state(man).holdUntil,1000+id.HOLD_MS);
 man.marketplaceIdentity={state:'clear',clearedAt:2000};assert.equal(id.state(man).pending,false);
});
