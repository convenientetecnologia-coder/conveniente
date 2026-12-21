'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const source=fs.readFileSync(require.resolve('./worker'),'utf8');
test('the worker binds a real ready probe and treats an idle getSweepBusy result as idle',async()=>{
 const a=source.indexOf('async function installDirectVirtusSchedule('),b=source.indexOf('\nconst directRouteLastAt',a);let options,probed=0;
 const page={url:()=> 'https://www.facebook.com/messages/'},browser={__ctNetworkPurpose:'virtus',pages:async()=>[page]},ctrl={browser,trabalhando:true},runner={enqueueScheduleCheck:action=>action(),getQueueDepth:()=>0,getSweepBusy:()=>({busy:false,reasons:[]}),stop:async()=>{}};
 const deltaVirtus={prepareProxyInbox:async()=>{probed++;return {ok:true,readiness:{ready:true}}}};
 const install=vm.runInNewContext(source.slice(a,b)+';installDirectVirtusSchedule',{directScheduleEnabled:()=>true,directVirtusRoutePlan:()=>({mode:'runtime_only'}),controllers:new Map([['account',ctrl]]),directVirtusScheduler:{attach:o=>(options=o,{stop(){}})},readJsonFile:()=>({perfis:{account:{active:true}}}),desiredPath:'fixture',isRobeBusy:()=>false,accountHost:{workPending:()=>false},deltaVirtus,loadDeltaVirtusRuntime:()=>true,proxyHealthCheckFor:()=>null,require:k=>k==='./virtusInboxRoute'?require(k):k==='./virtusDirectScheduler'?{inboxPending:async()=>({known:true,pending:false})}:{run:async()=>{}},browserHelper:{newPageDaConta(){}},provisionAudit:{append(){}},Date});
 await install('account',browser,runner);assert(options);assert.equal(typeof options.navigate,'function');assert.equal(await options.isBusy(),false);assert.equal((await options.probe()).ready,true);assert.equal(probed,1);
});
test('manual ID/renew handoff restores human control while ordinary posting cannot seize the human browser',async()=>{
 const a=source.indexOf('function installHybridAccountLifecycle('),b=source.indexOf('\nasync function closeDirectVirtusForRest',a);let lifecycle,stops=0,restored=0;
 const browser={isConnected:()=>true},ctrl={browser,humanControl:true},controllers=new Map([['account',ctrl]]);
 const install=vm.runInNewContext(source.slice(a,b)+';installHybridAccountLifecycle',{accountHost:{setWorkLifecycle:(n,l)=>{lifecycle=l}},controllers,directVirtusScheduler:{detach(){},resumeSoon:()=>0},stopVirtus:async()=>{stops++},__deltaDetachCdpSession:async()=>{},stopPruneLoop(){},robeMeta:{},Date,manifestStore:{read:async()=>({})},require:n=>{assert.equal(n,'./accountNetworkRest');return{until:()=>0}},provisionAudit:{append(){}},activateOnce:async()=>{const next={browser:{isConnected:()=>true}};controllers.set('account',next);restored++;return {ok:true}},syncDeltaHumanHoldBrowserGuard:async()=>{},ensureHumanOverlay:async()=>{}});
 install('account',ctrl);await assert.rejects(lifecycle.pause({browser,purpose:'publish'}),/owner_busy/);assert.equal(stops,0);
 await lifecycle.pause({browser,purpose:'id'});assert.equal(stops,1);browser.isConnected=()=>false;
 await lifecycle.resume({original:browser});assert.equal(restored,1);assert.equal(controllers.get('account').humanControl,true);assert.equal(controllers.get('account').trabalhando,false);
});
