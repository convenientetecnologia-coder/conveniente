'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),vm=require('node:vm'),{EventEmitter}=require('node:events');
test('ID and renewal from manual direct Chrome acquire its existing account session instead of requiring 5G',async()=>{
 const src=fs.readFileSync(require.resolve('./robeRail'),'utf8'),start=src.indexOf('async function openRobeRail('),end=src.indexOf('  if(!browser.__ctVirtusProxy&&proxyRequired)',start);
 assert.ok(start>0&&end>start);
 for(const purpose of ['id','renew']){
  const browser=new EventEmitter(),page={isClosed:()=>false};browser.__ctNetworkPurpose='human';browser.process=()=>({spawnargs:['chrome','--no-proxy-server']});browser.pages=async()=>[page];
  const session=require('./accountDirectSession');let opens=0;
  const open=vm.runInNewContext('('+src.slice(start,end)+'throw Error("unexpected fallback");})',{
   isolatedProfiles:new Set(),stepLog:{appendJSONL(){}},require:name=>({
    './manifestStore':{read:async()=>({accountFlags:{}})},'./accountSecurityGate':{fromFlags:()=>null},
    './accountBrowserHost':{requireBrowser:(_n,b)=>b},'./accountDirectSession':{enabled:()=>true,install:(b,n,o)=>session.install(b,n,{...o,config:{virtus:{sessionRhythm:{enabled:true}}}})},
    './directAccountRail':{open:async({browser:b,nome})=>{opens++;return {page:await b.__ctUnifiedDirect.primaryPage(),nome}}}
   }[name])
  });
  const result=await open({nome:'fixture',liveBrowser:browser,purpose,proxyRequired:false});assert.equal(result.page,page);assert.equal(opens,1);assert.equal(browser.__ctUnifiedDirect.nome,'fixture');
 }
});
