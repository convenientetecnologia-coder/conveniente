'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),path=require('path'),vm=require('vm');
const source=fs.readFileSync(path.join(__dirname,'robe.js'),'utf8');
function fixture(graphql){
 const a=source.indexOf('async function publishAndWatch('),b=source.indexOf('async function startRobe(',a);
 const pa=source.indexOf('async function resolveCurrentPublication('),pb=source.indexOf('// Constantes de thresholds',pa);
 let armed=false,cleanups=0,clicks=0;const rows=[];
 const rail={bytesToProxy:()=>1,armAndProve:async()=>({ok:true}),markPublishClick:async()=>{},waitPublishTransport:async()=>({ok:true,creationConfirmed:true,listingIds:['900001']}),withStage(){},backToDirect:async()=>{}};
 const page={isClosed:()=>false,browser:()=>({__ctRobeRail:rail}),__ctRobePublishManifest:{available:true,listingIds:['100001']}};
 const run=vm.runInNewContext(source.slice(pa,pb)+source.slice(a,b)+';publishAndWatch',{
  PUBLISH_OVERLAY_WATCH_MS:20000,attachLimitOverlaySentinel:async()=>{},manifestStore:{read:async()=>({})},
  require:name=>name==='./robePublishEvidence'?{setManifestBaseline(){}}:require(name),
  setupGraphqlPublishWatcher:()=>({arm(){armed=true},peek:()=>armed?graphql:null,pending:()=>false,wait:async()=>graphql,cleanup(){cleanups++}}),
  clickFlowExactRetry:async(_page,_name,options)=>{await options.onBeforePublish();await options.onPublishClick();clicks++;throw Error('compose_control_not_ready:control_not_stable')},
  stepLog:{appendJSONL:(_name,_flow,row)=>rows.push(row)},verifyOnSellerByTitle:async()=>null
 });
 return{run:()=>run(page,'Título','test'),rows,counts:()=>({cleanups,clicks})};
}
test('fresh creation acknowledgement survives a stale button after the page changed, with no second click',async()=>{
 const f=fixture({ok:true,creationAcknowledged:true,listingIds:['900001']});
 const result=await f.run();assert.equal(result.ok,true);assert.equal(result.listingId,'900001');
 assert.equal(result.confirmation,'graphql');assert.equal(f.counts().clicks,1);assert.ok(f.counts().cleanups>0);
 assert.ok(f.rows.some(row=>row.step==='publish_reconciled_after_ui_change'));
});
for(const [label,response]of[['no creation evidence',null],['preexisting listing',{ok:true,creationAcknowledged:true,listingIds:['100001'],preexisting:true}],['unconfirmed response',{ok:false,indeterminate:true,listingsIds:[]}]] ){
 test(label+' never turns a UI exception into a confirmed publication',async()=>{
  const f=fixture(response);await assert.rejects(f.run(),/compose_control_not_ready/);
  assert.equal(f.counts().clicks,1);assert.ok(f.counts().cleanups>0);
  assert.equal(f.rows.some(row=>row.step==='publish_reconciled_after_ui_change'),false);
 });
}
test('an unsubmitted advance sequence is captured as evidence and never called a publication',async()=>{
 const a=source.indexOf('async function clickFlowExactRetry('),b=source.indexOf('// --- O PATCH PRINCIPAL',a);
 const rows=[],clicks=[];const actions=[{kind:'avancar',handle:1},{kind:'avancar',handle:2}];
 const run=vm.runInNewContext(source.slice(a,b)+';clickFlowExactRetry',{
  dismissListingError:async()=>{},dismissOpenListbox:async()=>{},findFooterAction:async()=>actions.shift(),clickOnce:async(_page,handle)=>clicks.push(handle),sleep:async()=>{},
  stepLog:{appendJSONL:(_name,_flow,row)=>rows.push(row)},require:name=>name==='./uiCadence'?{pause:async()=>{}}:{read:async()=>({text:'Etapa sem Publicar',controls:[]})}
 });
 const result=await run({browser:()=>({})},'test',{maxSteps:2});
 assert.equal(result.publishClicked,false);assert.deepEqual(clicks,[1,2]);
 assert.ok(rows.some(row=>row.step==='composer_unsubmitted_evidence'));
});
