'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),{EventEmitter}=require('node:events');
const policy=require('./marketplaceIdentityState'),session=require('./accountDirectSession'),id=require('./robePostPublishId');
test('a known Messenger page can initialize the shared session before Robe even with an unused secondary tab',async()=>{
 const browser=new EventEmitter();browser.process=()=>({spawnargs:['chrome','--no-proxy-server']});
 const main={url:()=> 'https://www.facebook.com/messages/',isClosed:()=>false},other={url:()=> 'about:blank',isClosed:()=>false};browser.pages=async()=>[main,other];
 const shared=await session.prepare(browser,'fixture',{config:{virtus:{sessionRhythm:{enabled:true}}}});
 assert.equal(await shared.primaryPage(),main);assert.equal(browser.__ctUnifiedDirect,shared);assert.equal((await browser.pages()).length,2);
});
test('ambiguous pages remain a technical error and cannot become an account ID requirement',async()=>{
 const browser=new EventEmitter();browser.process=()=>({spawnargs:['chrome','--no-proxy-server']});browser.pages=async()=>[1,2].map(()=>({url:()=> 'https://www.facebook.com/marketplace/',isClosed:()=>false}));
 await assert.rejects(session.prepare(browser,'fixture',{config:{virtus:{sessionRhythm:{enabled:true}}}}),/primary_page_unconfirmed/);
 for(const error of ['unified_session_primary_page_unconfirmed','account_shared_transport_unavailable','account_direct_work_busy'])assert.equal(id.shouldMarkDocError({ok:false,error}),false);
});
test('a newly confirmed post and a loaded seller scan without current action clear an old required state immediately',()=>{
 const now=Date.parse('2026-12-24T10:00:00-03:00'),requiredAt=Date.parse('2026-12-22T16:00:00-03:00');
 const man={accountFlags:{marketplaceDocError:true,marketplaceDocErrorReason:'open_listing_failed'},marketplaceIdentity:{state:'pending',phase:'action_required',requiredAt},lastRobeSubmission:{confirmedAt:now-1000}};
 assert.equal(policy.readyToRecheck(man,now),true);
 policy.confirmDateClear(man,{now,days:['2026-12-24'],listReady:true,noAction:true});assert.equal(policy.state(man,now).pending,false);assert.equal(man.accountFlags.marketplaceDocError,undefined);
});
test('a first recovery post after a real document hold is enough; no second post or 100-minute delay is required',()=>{
 const now=Date.parse('2026-12-24T10:00:00-03:00'),man=policy.submitted({}, {now:now-policy.HOLD_MS-10000,day:'2026-12-23'});man.lastRobeSubmission={confirmedAt:now-1000};
 assert.equal(policy.readyToRecheck(man,now),true);policy.confirmDateClear(man,{now,days:['2026-12-24'],listReady:true,noAction:true});assert.equal(policy.state(man,now).pending,false);
});
test('an old publication, an unloaded list, a new requirement and an active document hold cannot clear the account',()=>{
 const now=100000,base={marketplaceIdentity:{state:'pending',phase:'action_required',requiredAt:90000},lastRobeSubmission:{confirmedAt:95000}};
 for(const proof of [{listReady:false,noAction:true},{listReady:true,noAction:false}]){const m=structuredClone(base);policy.confirmDateClear(m,{now,days:['2026-12-24'],...proof});assert(policy.state(m,now).pending);}
 const old=structuredClone(base);old.lastRobeSubmission.confirmedAt=80000;assert.equal(policy.readyToRecheck(old,now),false);
 const held=policy.submitted({}, {now:90000});held.lastRobeSubmission={confirmedAt:95000};assert.equal(policy.readyToRecheck(held,now),false);
});
test('post-publication technical errors do not cut a confirmed batch; explicit identity requirements still stop it',()=>{
 const source=fs.readFileSync(require.resolve('./robe'),'utf8'),from=source.indexOf('  return { ok: published, published, city: cidadePerfil, log: stepLogArr, postPublishId: postPublishIdResult,'),to=source.indexOf('\n}',from);
 const run=vm.runInNewContext('(postPublishIdResult)=>{const published=true,cidadePerfil="A",stepLogArr=[],rateLimitedHit=false,preserveCreatePageForHuman=false;'+source.slice(from,to)+'}');
 assert.equal(run({ok:false,error:'unified_session_primary_page_unconfirmed'}).batchStop,null);
 assert.equal(run({ok:false,error:'open_listing_failed',identityRequired:true}).batchStop,'id_or_human_required');
});
test('a direct native publication refreshes lastRobeSubmission even when a legacy caller has no rail handle',async()=>{
 const source=fs.readFileSync(require.resolve('./robe'),'utf8'),from=source.indexOf('      if(pubRes?.ok&&pubRes.publishClicked===true&&(pubRes.proxySent||pubRes.nativePublicationEvidence)'),to=source.indexOf('\n',from);assert(from>0);
 const run=vm.runInNewContext('(async(pubRes)=>{let saved={lastRobeSubmission:{listingId:"old",confirmedAt:1}};const manifestStore={update:async(_n,fn)=>{saved=fn(saved)}},nome="fixture",cidadePerfil="A",titulo="new title",Date={now:()=>1000};'+source.slice(from,to)+';return saved;})');
 const saved=await run({ok:true,publishClicked:true,nativePublicationEvidence:true,listingId:'1234567890'});assert.equal(saved.lastRobeSubmission.confirmedAt,1000);assert.equal(saved.lastRobeSubmission.listingId,'1234567890');assert.equal(saved.lastRobeSubmission.via,'direct_native');
 assert.equal((await run({ok:false,publishClicked:true})).lastRobeSubmission.listingId,'old');
});
