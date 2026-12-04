'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'api_perfis.js'),'utf8');
function fixture({operator='stock_provision:round',proxy=true,activateMs=180000,startMs=1000,activateError=null}={}){
 let handler,now=1000000,response;const calls=[];
 const ctx={app:{post(_url,fn){handler=fn}},logger:{info(){},warn(){},error(){}},issues:{async append(){}},assertPerfilExists(){},
  serverConfig:{readServerConfigEffective:()=>({virtus:{proxyEnabled:proxy}})},
  fileStore:{async withDesiredFileLockUpdate(fn){fn({perfis:{account:{}}})}},resumeCellsForHuman:async()=>{},
  require:name=>{if(name==='./manifestStore.js')return {async update(_nome,fn){fn({})}};if(name==='./robeManualRelease.js')return {getNewAccountPauseManualRelease:()=>true};throw Error('unexpected require '+name)},
  Date:{now:()=>now},
  workerClient:{async sendWorkerCommand(type,_payload,opts){calls.push({type,timeoutMs:opts.timeoutMs});const elapsed=type==='activate'?activateMs:startMs;now+=elapsed;if(elapsed>opts.timeoutMs)return {ok:false,error:'timeout'};if(type==='activate'&&activateError)return {ok:false,error:activateError};return {ok:true}}}};
 const begin=source.indexOf("  app.post('/api/perfis/:nome/start-work'"),end=source.indexOf('\n  app.post(',begin+1);
 assert.ok(begin>=0&&end>begin);vm.runInNewContext(source.slice(begin,end),ctx);
 return {calls,run:async()=>{await handler({params:{nome:'account'},headers:{'x-operator':operator}},{json:x=>(response=x)});return response}};
}
test('post-cadastro activation can wait over one minute for a chair and then really start work',async()=>{
 const f=fixture();assert.equal((await f.run()).ok,true);assert.deepEqual(f.calls.map(x=>x.type),['activate','start_work']);
 assert.equal(f.calls[1].timeoutMs,25*60*1000-180000);
});
test('manual proxy start shares one deadline across admission and runtime startup',async()=>{
 const f=fixture({operator:'ui',activateMs:23*60*1000,startMs:60000});assert.equal((await f.run()).ok,true);
 assert.equal(f.calls[1].timeoutMs,2*60*1000);
});
test('a real activation restriction is propagated and never starts the account',async()=>{
 const f=fixture({activateMs:1000,activateError:'captcha_checkpoint'});const r=await f.run();assert.equal(r.ok,false);assert.equal(r.error,'captcha_checkpoint');assert.equal(f.calls.length,1);
});
test('direct network keeps its existing short command limit',async()=>{
 const f=fixture({operator:'ui',proxy:false,activateMs:65000});const r=await f.run();assert.equal(r.ok,false);assert.equal(r.error,'timeout');assert.equal(f.calls.length,1);
});
