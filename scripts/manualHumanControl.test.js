'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),vm=require('vm');
const policy=require('./manualHumanControl'),{reason}=require('./terminalAccountPolicy');
const source=fs.readFileSync(require.resolve('./worker'),'utf8');
test('opening for human inspection preserves the operator hold before any launch or pending cadastro tick',()=>{
 const w=policy.request({provisioningResult:{state:'blocked',reason:'whatsapp_confirm'}},'manual',123);
 assert.equal(policy.preserveOnOpen(w,'human'),true);assert.equal(policy.preserveOnOpen(w,'auto'),true);
 assert.equal(policy.preserveOnOpen({humanHold:true},'human'),true);
 assert.equal(policy.preserveOnOpen({humanHold:true},'auto'),false);
 assert.match(source,/_humanHoldAtStart && !require\('\.\/manualHumanControl'\)\.preserveOnOpen\(desired\.perfis\?\.\[nome\], networkPurpose\)/);
});
test('only an explicit manual request exempts the account; automatic human flags do not',()=>{
 for(const want of [{},{humanHold:true},{humanControl:true},{manualHuman:{source:'detector',token:'x'}},{manualHuman:{source:'operator'}}])assert.equal(policy.requested(want),false);
 assert.equal(policy.requested(policy.request({},'operator-1',123)),true);
});
test('close preserves account problems; resume clears old verdict without manufacturing login success',()=>{
 const original={provisioningResult:{state:'blocked',reason:'captcha_checkpoint',at:10},city:'Teresina'};
 const hold=policy.request(original,'operator-1',123),closed=policy.release(hold),resumed=policy.resume(hold);
 assert.equal(closed.provisioningResult,original.provisioningResult);assert.equal(closed.humanHold,false);
 assert.equal(resumed.provisioningResult,undefined);assert.equal(resumed.provisioningPreviousResult,original.provisioningResult);
 assert.equal(resumed.virtus,'off');assert.equal(resumed.provisioningPending,false);
 const man={password:'fixture',cookies:[{fixture:true}],fp:{seed:7},userDataDir:'fixed',accountFlags:{captchaCheckpoint:true,accountCodeEmail:true},loginFlow:{stage:'incomplete'}};
 const reset=policy.resetProblems(man,123);
 assert.deepEqual(reset.accountFlags,{});assert.equal(reset.loginFlow,undefined);
 for(const k of ['password','cookies','fp','userDataDir'])assert.equal(reset[k],man[k]);
 assert.equal(reset.manualHumanReview.previousFlags.captchaCheckpoint,true);
 assert.equal(policy.release(policy.request({},'new'),'old').manualHuman.token,'new');
});
test('an imported account that never completed cadastro returns to its existing 5G cadastro queue on resume',()=>{
 assert.equal(policy.needsCadastro({stockAccountId:5299,configuredAt:null}),true);
 assert.equal(policy.needsCadastro({stockAccountId:4831,configuredAt:123}),false);
 assert.equal(policy.needsCadastro({}),false);
 const want=policy.request({provisioningResult:{state:'blocked',reason:'captcha_checkpoint'}},'manual');
 const next=policy.resume(want,{cadastro:true});
 assert.equal(next.provisioningPending,true);assert.equal(next.active,false);assert.equal(next.virtus,'off');
 assert.equal(next.provisioningResult,undefined);assert.equal(policy.requested(next),false);
 assert.equal(next.provisioningPreviousResult.reason,'captcha_checkpoint');
});
function terminalFixture(){
 const start=source.indexOf('const terminalClosePending=new Set();'),end=source.indexOf('\nasync function ensureTerminalHumanHoldOnce',start);
 const tasks=[],events=[],state={perfis:{a:{}}},ctrl={browser:{__ctVirtusProxy:{close:async()=>events.push('disconnect')}}};
 const schedule=vm.runInNewContext(source.slice(start,end)+';scheduleTerminalBrowserClose',{
  Set,Date,setImmediate:fn=>tasks.push(fn),require:p=>p==='./manualHumanControl'?policy:{reason},
  readJsonFile:()=>state,desiredPath:'fixture',controllers:new Map([['a',ctrl]]),
  isRobeBusy:()=>false,isProfileOpening:()=>false,readAccountFlags:async()=>({captchaCheckpoint:true}),
  syncClosedTerminalDesiredState:async()=>events.push('desired-off'),handlers:{deactivate:async()=>{events.push('close');return {ok:true}}},provisionAudit:{append(){}}
 });return {schedule,tasks,events,state};
}
test('terminal closure still occurs automatically and never creates a manual hold',async()=>{
 const f=terminalFixture();f.schedule('a',{captchaCheckpoint:true});await f.tasks[0]();assert.deepEqual(f.events,['desired-off','disconnect','close']);
 assert.equal(policy.requested(f.state.perfis.a),false);
});
test('manual hold defeats both a new close and a previously queued close, and release permits closure again',async()=>{
 const f=terminalFixture();f.schedule('a',{captchaCheckpoint:true});f.state.perfis.a=policy.request({},'manual');
 await f.tasks[0]();assert.deepEqual(f.events,[]);f.schedule('a',{captchaCheckpoint:true});assert.equal(f.tasks.length,1);
 f.state.perfis.a=policy.release(f.state.perfis.a);f.schedule('a',{captchaCheckpoint:true});await f.tasks[1]();assert.equal(f.events.at(-1),'close');
});
test('the native bulk invoke endpoint includes closed accounts, without invoking an already held live account',async()=>{
 const api=fs.readFileSync(require.resolve('./api_perfis'),'utf8'),start=api.indexOf("  app.post('/api/perfis/invoke-human-all-active', async (req, res) => {");
 const end=api.indexOf('\n  // ===== NOVO ENDPOINT:',start),calls=[],tasks=[],states={};
 const ctx={require,Date,setImmediate:fn=>tasks.push(fn),opsState:{get:()=>null,begin(){},update(){},finish:(key,result)=>states[key]=result,isCancelRequested:()=>false},fileStore:{readJsonSafe:()=>({perfis:{}})},app:{post:(url,fn)=>ctx.handler=fn},issues:{append:async()=>{}},resumeCellsForHuman:async()=>{},
  workerClient:{sendWorkerCommand:async(type,p)=>{if(type==='get-status')return {perfis:[{nome:'closed',active:false},{nome:'active',active:true},{nome:'held',active:true,humanControl:true}]};calls.push(p.nome);return {ok:true}}}};
 vm.runInNewContext(api.slice(start,end),ctx);let result;await ctx.handler({}, {json:r=>result=r});
 assert.equal(result.queued,true);assert.deepEqual(calls,[]);await tasks[0]();
 assert.deepEqual(calls,['closed','active']);assert.equal(states.invoke_human_all.ok,2);
});
