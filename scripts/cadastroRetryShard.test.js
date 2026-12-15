'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(require.resolve('./worker'),'utf8');
const start=source.indexOf('let cadastroRetryBusy = false;'),end=source.indexOf('async function resumeOneCadastro',start);
function fixture(perfis,extra={}){
 const calls=[],context={proxyOpeningEnabled:()=>false,directScheduleEnabled:()=>false,readJsonFile:()=>({perfis}),desiredPath:'fixture',provisionLock:{isActive:()=>false},require:()=>require('./accountProvisioningState'),controllers:new Map(),robeMeta:{},inShard:n=>n.startsWith('own'),setImmediate:fn=>calls.push(fn),resumeOneCadastro:async()=>{},...extra};
 const kick=vm.runInNewContext(source.slice(start,end)+'\nkickCadastroRetry',context);return {kick,calls};
}
test('an active profile in another worker cannot starve this worker signup queue',()=>{
 const f=fixture({own_pending:{provisioningPending:true},other_active:{active:true}});f.kick();f.kick();assert.equal(f.calls.length,1);
});
test('an actual opening in this worker still runs before signup',()=>{
 const f=fixture({own_pending:{provisioningPending:true},own_opening:{active:true}});f.kick();assert.equal(f.calls.length,0);
});
test('signup pending on an otherwise idle worker is work, not idle shutdown',()=>{
 const begin=source.indexOf('    const hasOpenIntent = (() => {',source.indexOf('async function nurseTick'));
 const finish=source.indexOf('    if (controllers.size === 0)',begin);
 const check=perfis=>vm.runInNewContext(source.slice(begin,finish)+'\nhasOpenIntent',{desired0:{perfis},autoOpenEnabled:false,inShard:n=>n.startsWith('own')});
 assert.equal(check({own_pending:{provisioningPending:true}}),true);assert.equal(check({other_pending:{provisioningPending:true}}),false);assert.equal(check({}),false);
});

 test('proxy cadastro competes for capacity while other independent openings are queued',()=>{
 const f=fixture({own_pending:{provisioningPending:true},own_opening:{active:true}},{proxyOpeningEnabled:()=>true});f.kick();f.kick();assert.equal(f.calls.length,1);
 });

test('a resting profile or a locked folder does not occupy the launch queue',()=>{
 const perfis={own_pending:{provisioningPending:true},own_held:{active:true}};
 for(const extra of [{directScheduleEnabled:()=>true,directVirtusScheduler:{mayOpen:()=>false}},
                     {robeMeta:{own_held:{profileRetry:{nextAt:Date.now()+60000}}}}]){
  const f=fixture(perfis,{...extra,readJsonFile:()=>({perfis,_openAll:{active:true,independent:true}})});
  f.kick();assert.equal(f.calls.length,1);
 }
});
