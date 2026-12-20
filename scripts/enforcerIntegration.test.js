'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
test('actual enforcer yields both before acquiring navigation and after a queued route wins',async()=>{
 const source=fs.readFileSync(path.join(__dirname,'virtusDelta.js'),'utf8'),a=source.indexOf('function startMarketplacePresenceEnforcer('),b=source.indexOf('\nasync function isMarketplaceFilterVisible',a);
 for(const late of [false,true]){
  let tick,gotos=0,reactivate=0;const browser={__ctVirtusNavigation:{active:!late}},page={browser:()=>browser,isClosed:()=>false,url:()=> 'https://www.facebook.com/',__virtusDeltaMarketplaceGuard:{outsideMessagesSince:1000}};
  const realRequire=require,ctx={DELTA_MARKETPLACE_ENFORCER_ENABLED:true,DELTA_MARKETPLACE_ENFORCER_INTERVAL_MS:96000,DELTA_MARKETPLACE_ENFORCER_FAIL_COOLDOWN_MS:300000,DELTA_MARKETPLACE_RETURN_TO_MESSAGES_MS:45000,
   Date:{now:()=>100000},logInfo(){},humanPause:async()=>{},__isMessengerThreadUrl:()=>false,isMarketplaceFilterActive:async()=>false,ensureMarketplaceFilterActive:async()=>{reactivate++},
   setInterval:fn=>(tick=fn,{unref(){}}),setTimeout:()=>({unref(){}}),clearInterval(){},clearTimeout(){},
   require:name=>name==='./connectLane.js'?{withHeavyNav:async(_,fn)=>{browser.__ctVirtusNavigation.active=true;await fn()}}:realRequire(name)};
  page.goto=async()=>gotos++;
  const start=vm.runInNewContext(source.slice(a,b)+'\nstartMarketplacePresenceEnforcer',ctx),handle=start(page);await tick();await new Promise(setImmediate);handle.stop();
  assert.equal(gotos,0);assert.equal(reactivate,0);
 }
});
