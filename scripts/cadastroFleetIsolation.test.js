'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(require.resolve('./dashboard'),'utf8');
async function signup({lowRam=false,configureError=null}={}){
 let now=10000;const active=new Map(Array.from({length:20},(_,i)=>['serving-'+i,{active:true,working:true}])),before=JSON.stringify([...active]),calls=[];
 const a=source.indexOf('async function execStockProvision('),b=source.indexOf('// ===== ALTERAÇÃO INÍCIO: add notifierBaseFromEndpoints',a);
 const run=vm.runInNewContext(source.slice(a,b)+';execStockProvision',{
  process:{env:{STOCK_PROVISION_QUIESCE_ENABLED:'1',STOCK_PROVISION_RECYCLE_AFTER_CONFIGURE:'1',STOCK_PROVISION_MAX_HARD_DEACTIVATIONS:'100'}},
  provisionLock:{tryAcquire:()=>({ok:true,lock:{untilMs:now+1200000}}),release(){}},provisionAudit:{append(){}},
  ramPolicy:{snapshotPolicy:()=>({reserveProvisionMB:1000})},Date:{now:()=>now},setTimeout,require,sleep:async ms=>{now+=ms},
  httpJson:async(url,options={})=>{
   calls.push({url,method:options.method||'GET'});
   if(url==='/api/sys')return {mem:{freeMB:lowRam?100:64000}};
   if(url==='/api/perfis')return {ok:true,perfil:{nome:'registering',cidade:'Fixture'}};
   if(url==='/api/perfis/registering/activate'){active.set('registering',{active:true,working:false});return {ok:true}};
   if(url==='/api/perfis/registering/configure')return configureError?{ok:false,error:configureError}:{ok:true};
   if(url==='/api/perfis/registering/start-work'){active.set('registering',{active:true,working:true});return {ok:true}};
   if(url==='/api/perfis/registering/manifest')return {manifest:{}};
   if(/\/registering\/(label|robe-mode)$/.test(url))return {ok:true};
   throw Error('cadastro must not touch the other accounts: '+url);
  }
 });
 const result=await run({id:'fixture',payload:{actions:[{stockAccountId:1,label:'Fixture',login:'fixture',password:'fixture',city:'Fixture',cookies:[]}]}});
 assert.equal(JSON.stringify([...active].filter(([n])=>n!=='registering')),before);
 assert.equal(calls.some(c=>/deactivate|pause|close|stop|\/api\/status/.test(c.url)),false);
 return {result,active,calls};
}
test('20 working accounts remain working while the actual stock handler registers account 21, even with legacy pause switches set',async()=>{
 const f=await signup();assert.equal(f.result.ok,true,JSON.stringify(f.result));assert.equal(f.active.size,21);assert.equal(f.active.get('registering').working,true);
 assert.equal(f.result.results[0].maintenanceMode,false);
});
test('insufficient memory defers cadastro without stopping or closing the existing 20 browsers',async()=>{
 const f=await signup({lowRam:true});assert.equal(f.result.ok,false);assert.match(f.result.results[0].error,/ram_low_wait_timeout/);assert.equal(f.active.size,20);
});
test('a confirmed restriction on the new account does not stop the other accounts',async()=>{
 const f=await signup({configureError:'captcha_checkpoint'});assert.equal(f.result.ok,false);assert.equal(f.result.results[0].error,'captcha_checkpoint');assert.equal(f.active.get('registering').working,false);
});
