'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(require.resolve('./worker'),'utf8');
function queuedStart(context){
 const handler=source.indexOf("async ['robe-play']({ nome })");
 const start=source.indexOf('        robeQueue.enqueue(nome, async () => {',handler);
 const from=source.indexOf('\n',start),end=source.indexOf("          try { logger.info('[WORKER][robe-play] Robe start'",from);
 assert(handler>0&&start>handler&&end>from);
 return vm.runInNewContext('(async()=>{'+source.slice(from,end)+'\nreturn {ready:true,ctrl};})()',context);
}
function fixture({live=false,want={active:true},openResult={ok:true},throwOpen=false}={}){
 const browser={isConnected:()=>true},ctrl={browser},controllers=new Map(live?[['account',ctrl]]:[]),calls={opens:0,meta:[],reports:[]};
 const context={nome:'account',controllers,robeUpdateMeta:(_,row)=>calls.meta.push(row),
  getWorkingProfileNames:()=>[],isLiveBrowserCtrl:c=>!!c?.browser?.isConnected?.(),directScheduleEnabled:()=>true,
  readJsonFile:()=>({perfis:{account:want}}),desiredPath:'fixture',readDesiredHumanHoldFlag:()=>!!want.humanHold,
  isAccountProvisioningPending:()=>false,require:name=>{assert.equal(name,'./manualHumanControl');return require('./manualHumanControl');},
  activateOnce:async(n,source,operator)=>{calls.opens++;assert.equal(n,'account');assert.equal(source,'direct_robe_due');assert.equal(operator,'automation');if(throwOpen)throw Error('profile_busy');if(openResult.ok&&!openResult.deferred)controllers.set(n,ctrl);return openResult;},
  reportAction:async(_,kind,text)=>calls.reports.push({kind,text}),console};
 return{context,calls,browser,ctrl};
}
test('a manual Play queued before a cold rest reopens that account at its turn',async()=>{
 const f=fixture(),result=await queuedStart(f.context);
 assert.equal(f.calls.opens,1);assert.equal(result.ready,true);assert.equal(result.ctrl,f.ctrl);assert.equal(result.ctrl.browser,f.browser);
});
test('an account still open when its turn starts reuses its existing browser',async()=>{
 const f=fixture({live:true}),result=await queuedStart(f.context);assert.equal(f.calls.opens,0);assert.equal(result.ctrl,f.ctrl);
});
test('a canceled or human-held queued Play never reopens or starts work',async()=>{
 for(const want of [{active:false},{active:true,humanHold:true},{active:true,manualHuman:{source:'operator',token:'fixture'}}])for(const live of [false,true]){
  const f=fixture({want,live}),result=await queuedStart(f.context);assert.equal(result,undefined);assert.equal(f.calls.opens,0);assert.equal(f.calls.meta.at(-1).emExecucao,false);
 }
});
test('a proxy-only account does not silently open a direct browser',async()=>{
 const f=fixture();f.context.directScheduleEnabled=()=>false;
 const result=await queuedStart(f.context);assert.equal(result,undefined);assert.equal(f.calls.opens,0);
});
test('a deferred or failed opening releases execution state without pretending it is ready',async()=>{
 for(const options of [{openResult:{ok:true,deferred:true}},{openResult:{ok:false,error:'account_rate_limited'}},{throwOpen:true}]){
  const f=fixture(options),result=await queuedStart(f.context);assert.equal(result,undefined);assert.equal(f.calls.opens,1);assert.equal(f.calls.meta.at(-1).emExecucao,false);
 }
});
