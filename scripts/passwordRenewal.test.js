'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const renewal=require('./passwordRenewal'),gate=require('./accountSecurityGate');
const cookies=[{name:'c_user',value:'123',domain:'.facebook.com'},{name:'xs',value:'old-session',domain:'.facebook.com'}];
const fresh=cookies.map(c=>({...c,value:c.name==='xs'?'new-session':c.value}));
function inspectPassword({body='Agora crie uma nova senha Sua antiga senha não é mais segura. Você não pode mais usá-la.',social=false,hostname='www.facebook.com'}={}){
 const node={innerText:body,closest:()=>null,getBoundingClientRect:()=>({width:100,height:50})};
 return vm.runInNewContext('('+gate.inspect.toString()+')()',{document:{body:{innerText:body},querySelectorAll:s=>s.includes('h1,h2')?[node]:s==='[role="grid"],[role="feed"]'&&social?[node]:[]},location:{hostname,pathname:'/checkpoint/test'},getComputedStyle:()=>({display:'block',visibility:'visible'})});
}
test('mandatory new-password screen is a precise wait; feed text, ordinary login and optional advice are not',()=>{
 assert.equal(inspectPassword().state,'password');
 assert.equal(inspectPassword({social:true}).state,'none');
 assert.equal(inspectPassword({hostname:'example.org'}).state,'none');
 for(const body of ['Email Senha Entrar','Troque a senha para manter sua conta segura','Crie uma nova senha para continuar esta conversa'])assert.equal(inspectPassword({body}).state,'none');
});
test('new-password screen stops before password submission, persists one wait and blocks automatic recovery',async()=>{
 let man={loginFlow:{stage:'technical_wait'},accountFlags:{loginRequired:true,loginRemediateFailed:true,loginRemediateFailedReason:'timeout'}};
 const out=await gate.check({nome:'test',page:{evaluate:async()=>({state:'password',reason:renewal.reason})},persist:async()=>{man=renewal.mark(man,100)}});
 assert.equal(out.ok,false);assert.equal(man.accountFlags.passwordChangeRequired,true);assert.equal(man.accountFlags.loginRemediateFailed,undefined);
 assert.equal(gate.fromFlags(man.accountFlags),renewal.reason);
 assert.equal(require('./loginFlowState').summarize({...man.accountFlags,loginFlow:man.loginFlow}).label,'Aguardando nova senha');
 assert.equal(require('./cadastroRecovery').eligible({active:false},man),false);
 const d={perfis:{test:{provisioningPending:true}}};await require('./accountProvisioningState').settle([{profileName:'test',error:'account_security:password_change_required'}],{update:async fn=>fn(d),now:()=>100});
 assert.equal(d.perfis.test.provisioningPending,false);assert.equal(d.perfis.test.provisioningResult.reason,renewal.reason);
});
function routeFixture(){
 let man=renewal.mark({password:'old',login:'fixture',cookies},100),desired={perfis:{test:{active:false,provisioningResult:{state:'blocked',reason:renewal.reason}}}},writes=0,fail=false;
 const source=fs.readFileSync(require.resolve('./api_perfis'),'utf8'),a=source.indexOf("  app.post('/api/perfis/:nome/stock-update'"),b=source.indexOf('\n  // Iniciar atendimento/postagem',a);
 let handler;
 vm.runInNewContext(source.slice(a,b),{app:{post:(_,fn)=>handler=fn},require,Date,assertPerfilExists(){},manifestStore:{read:async()=>man,update:async(_,fn)=>{man={...man,...fn(man)}}},fileStore:{updatePerfilLabel(){},withDesiredFileLockUpdate:async fn=>{if(fail){fail=false;throw Error('busy')}writes++;return fn(desired)}},workerClient:{sendWorkerCommand:async()=>{throw Error('no browser may be touched before cadastro admission')}}});
 return {get man(){return man},get desired(){return desired},get writes(){return writes},failOnce(){fail=true},async push(body){let response;await handler({params:{nome:'test'},headers:{'x-operator':'stock_push'},body},{json:r=>response=r});return response}};
}
for(const [name,patch]of [['password',{password:'new'}],['cookies',{cookies:fresh}],['both',{password:'new',cookies:fresh}]])test('actual stock endpoint queues one cadastro on '+name+' update, never touches browser and duplicate delivery is inert',async()=>{
 const f=routeFixture(),out=await f.push(patch);
 assert.equal(out.ok,true);assert.equal(out.loginQueued,true);assert.equal(f.man.accountFlags.passwordChangeRequired,undefined);
 assert.equal(f.man.accountSecurity,null);assert.equal(f.man.loginFlow.stage,'queued');
 assert.equal(f.man.accountFlags.loginAttemptCount,0);
 assert.equal(f.desired.perfis.test.provisioningPending,true);assert.equal(f.desired.perfis.test.provisioningResult,undefined);
 const revision=f.desired.perfis.test.stockAuthUpdateId;
 const again=await f.push(patch);assert.equal(again.ok,true);assert.equal(again.loginQueued,false);assert.equal(f.writes,1);assert.equal(f.desired.perfis.test.stockAuthUpdateId,revision);
 if(patch.cookies)assert.equal(f.man.cookies.find(c=>c.name==='xs').value,'new-session');
 if(patch.password)assert.equal(f.man.password,'new');
});
test('label-only save and identical credentials keep waiting; reordered cookies also do not restart',async()=>{
 const f=routeFixture();for(const patch of [{label:'New label'},{password:'old'},{cookies:[...cookies].reverse()}]){
  const r=await f.push(patch);assert.equal(r.ok,true);assert.equal(r.loginQueued,false);assert.equal(f.man.accountFlags.passwordChangeRequired,true);
 }assert.equal(f.writes,0);
});
test('failed desired save retains a pending marker; retried push completes the same update once',async()=>{
 const f=routeFixture();f.failOnce();assert.equal((await f.push({password:'new'})).ok,false);assert.equal(f.man.stockAuthUpdate.pending,true);
 const id=f.man.stockAuthUpdate.id;assert.equal((await f.push({password:'new'})).loginQueued,true);assert.equal(f.man.stockAuthUpdate.pending,false);assert.equal(f.desired.perfis.test.stockAuthUpdateId,id);
});
test('renewing credentials preserves unrelated real account restrictions',()=>{
 const before=renewal.mark({cookies,password:'old',accountFlags:{banned:true,captchaCheckpoint:true}});
 const next=renewal.prepareUpdate(before,{...before,password:'new'});assert.equal(next.accountFlags.banned,true);assert.equal(next.accountFlags.captchaCheckpoint,true);
});
