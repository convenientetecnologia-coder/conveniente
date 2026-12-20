'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),Module=require('node:module'),vm=require('node:vm');
const rhythm=require('./robeRhythm');
function isolatedConfig(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'robe-ritmo-config-'));
 t.after(()=>{assert(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep));fs.rmSync(root,{recursive:true,force:true});});
 const reload=()=>{
  const file=path.join(root,'scripts','serverConfig.js'),m=new Module(file,module);m.filename=file;m.paths=module.paths;
  m.require=name=>name.startsWith('.')?require(path.resolve(__dirname,name)):require(name);
  m._compile(fs.readFileSync(path.join(__dirname,'serverConfig.js'),'utf8'),file);return m.exports;
 };
 return{config:reload(),reload,root};
}
test('actual config writer persists partial rhythm edits, independent switches and base settings across restart',t=>{
 const f=isolatedConfig(t),c=f.config;
 assert.equal(c.DEFAULTS.robe.cooldownMinMinutes,150);assert.equal(c.DEFAULTS.robe.postsPerBatchMax,10);
 assert.equal(c.DEFAULTS.robe.postingWindow.endMinute,1380);
 const first=c.writeServerConfigAtomic({payload:{robe:{cooldownMinMinutes:170,cooldownMaxMinutes:230,postsPerBatchMin:3,postsPerBatchMax:10,
  config_ritmo:{dayoff_ativo:false,pular_disparo_chance:25,modo_leve_dias_semana:['sábado','domingo']}}}});
 assert.equal(first.ok,true,JSON.stringify(first));
 const second=c.writeServerConfigAtomic({payload:{robe:{config_ritmo:{dayoff_chance:8}}}});assert.equal(second.ok,true);
 const r=f.reload().readServerConfigEffective().robe;
 assert.equal(r.cooldownMinMinutes,170);assert.equal(r.cooldownMaxMinutes,230);assert.equal(r.postsPerBatchMax,10);
 assert.equal(r.config_ritmo.dayoff_ativo,false);assert.equal(r.config_ritmo.dayoff_chance,8);assert.equal(r.config_ritmo.pular_disparo_chance,25);
 assert.deepEqual(r.config_ritmo.modo_leve_dias_semana,['sábado','domingo']);
 assert.equal(c.writeServerConfigAtomic({payload:{robe:{config_ritmo:{ativo:false}}}}).ok,true);
 assert.equal(f.reload().readServerConfigEffective().robe.config_ritmo.ativo,false);
});
test('invalid API values cannot alter persisted config; direct valid file edits are loaded',t=>{
 const f=isolatedConfig(t),c=f.config;assert.equal(c.writeServerConfigAtomic({payload:{robe:{config_ritmo:{}}}}).ok,true);
 const before=fs.readFileSync(c.CONFIG_PATH,'utf8');
 for(const config_ritmo of [{dayoff_max_minutos:1441},{dayoff_min_minutos:1300,dayoff_max_minutos:1200},{dayoff_chance:101},{modo_leve_dias_semana:['feriado']},{pular_disparo_ativo:1},[]]){
  assert.equal(c.writeServerConfigAtomic({payload:{robe:{config_ritmo}}}).ok,false,JSON.stringify(config_ritmo));assert.equal(fs.readFileSync(c.CONFIG_PATH,'utf8'),before);
 }
 const raw=JSON.parse(before);raw.robe.config_ritmo.dayoff_chance=12;raw.robe.config_ritmo.modo_leve_dias_semana=['terça'];fs.writeFileSync(c.CONFIG_PATH,JSON.stringify(raw));
 assert.equal(f.reload().readServerConfigEffective().robe.config_ritmo.dayoff_chance,12);
 assert.deepEqual(f.reload().readServerConfigEffective().robe.config_ritmo.modo_leve_dias_semana,['terça']);
});
test('actual worker does not freeze new wall-clock pauses when Chrome closes, and legacy timers retain their behavior',async()=>{
 const source=fs.readFileSync(require.resolve('./worker'),'utf8'),now=Date.parse('2026-12-19T12:00:00-03:00');
 const freeze=source.slice(source.indexOf('async function freezeCooldownIfNotWorking('),source.indexOf('async function unfreezeCooldownIfWorking('));
 const normalize=source.slice(source.indexOf('async function normalizeCooldown('),source.indexOf('function _robeBlockedByFromMeta('));
 for(const owned of [true,false]){
  const future=now+24*3600000,m={robeCooldownUntil:future,robeCooldownRemainingMs:0,...(owned?{robeRhythm:{lastEvent:{step:'robe_rhythm_next',nextAt:future,path:'dayoff'}}}:{})};
  const api=vm.runInNewContext(freeze+normalize+';({freezeCooldownIfNotWorking,normalizeCooldown})',{
   Date:{now:()=>now},controllers:new Map(),directRobeClockRuns:()=>false,robeMeta:{},issues:{append:async()=>{}},releaseLimitPostingIfExpired:async()=>{},
   manifestStore:{read:async()=>m,update:async(_a,patch)=>patch(m)},require:name=>require(name)
  });
  await api.freezeCooldownIfNotWorking('a');const seconds=await api.normalizeCooldown('a');assert.equal(seconds,24*3600);
  assert.equal(m.robeCooldownUntil,owned?future:0);assert.equal(m.robeCooldownRemainingMs,owned?0:24*3600000);
 }
});

test('production worker queue receives no job after a Day-Off or skip, and repeated enqueue checks do not redraw',async()=>{
 const source=fs.readFileSync(require.resolve('./worker'),'utf8'),now=Date.parse('2026-12-19T12:00:00-03:00');
 const gate=source.slice(source.indexOf('async function robeIsAutoEnqueueEligible('),source.indexOf('async function robeSetAwaitingEnqueue('));
 const queue=source.slice(source.indexOf('async function robeEnqueueAuto('),source.indexOf('async function robeFallbackLightTick('));
 assert(queue.length>0&&queue.length<4000);
 for(const action of ['dayoff','skip','post']){
  let queued=false,count=0,draws=0;const manifest={robeCooldownUntil:0};
  const cfg={postsPerBatchMin:3,postsPerBatchMax:10,postingWindow:{enabled:false},config_ritmo:{ativo:action!=='post',modo_leve_ativo:false,dayoff_ativo:action==='dayoff',dayoff_chance:100,pular_disparo_ativo:action==='skip',pular_disparo_chance:100}};
  const store={read:async()=>manifest,update:async(_a,patch)=>{patch(manifest);return manifest;}};
  const service=rhythm.createRhythm({store,clock:()=>now,random:()=>{draws++;return 0},onEvent(){}});
  const api=vm.runInNewContext(gate+queue+';robeEnqueueAuto',{
   Date:{now:()=>now},process:{env:{}},getRuntimeServerConfig:()=>({robe:cfg}),directScheduleEnabled:()=>false,isDeltaEngineActiveStrict:()=>false,
   provisionLock:{get:()=>({})},robeMeta:{},controllers:new Map([['a',{browser:{},trabalhando:true,virtus:true}]]),
   readAccountFlags:async()=>({}),isFrozenNow:()=>false,isOxyFaxinaHold:()=>false,unfreezeCooldownIfWorking:async()=>{},normalizeCooldown:async()=>0,
   manifestStore:store,readDesiredHumanHoldFlag:()=>false,robeUpdateMeta(){},robeSetAwaitingEnqueue:async()=>{},robeQueuedCycle:async()=>{},logger:{info(){}},provisionAudit:{append(){}},
   robeQueue:{inQueue:()=>queued,isActive:()=>false,enqueue:()=>{queued=true;count++;return true}},
   require:name=>name==='./robeRhythm'?service:name==='./provisionAutomationPolicy'?{blocksPrimary:()=>false}:require(name)
  });
  const r=await api('a');assert.equal(r.ok,action==='post');assert.equal(count,action==='post'?1:0);
  const before=draws;await api('a');assert.equal(draws,before);assert.equal(count,action==='post'?1:0);
 }
});
test('actual UI controls hydrate/save all weekdays, toggle fields, percentages and hours; invalid values are rejected',async t=>{
 const html=fs.readFileSync(path.join(__dirname,'..','public','index.html'),'utf8');
 const label=html.indexOf('<label>Robe — ritmo individual por conta</label>'),a=html.lastIndexOf('<div class="form-row">',label),b=html.lastIndexOf('<div class="form-row">',html.indexOf('<label>Robe — preço do anúncio</label>',label));
 const start=html.indexOf('      const ritmoFields = '),end=html.indexOf('      const minutesToTime = ',start);
 assert(a>0&&b>a&&start>0&&end>start);
 const browser=await require('puppeteer').launch({headless:true,args:['--no-sandbox','--disable-background-networking']});
 try{
  const page=await browser.newPage();await page.setViewport({width:1100,height:1050});
  const style=html.match(/<style>([\s\S]*?)<\/style>/)[1];
  await page.setContent('<style>'+style+'</style><div class="modal-box srv-cfg-modal" style="position:static;margin:20px;max-height:none;width:900px"><div id="fixture">'+html.slice(a,b)+'</div></div>');
  await page.addScriptTag({content:'const box=document.getElementById("fixture");'+html.slice(start,end)+';window.ritmoControls={loadRitmo,readRitmo};'});
  const defaults=await page.evaluate(()=>{window.ritmoControls.loadRitmo({});return window.ritmoControls.readRitmo();});assert.deepEqual(defaults,rhythm.DEFAULTS);
  const changes={...rhythm.DEFAULTS,ativo:false,modo_leve_ativo:false,pular_disparo_ativo:false,dayoff_ativo:false,
   modo_leve_dias_semana:['segunda','terça','quarta','quinta','sexta','sábado','domingo'],modo_leve_chance_dias_normais:0,pular_disparo_chance:100,dayoff_chance:9,dayoff_min_minutos:1260,dayoff_max_minutos:1380};
  const read=await page.evaluate(changes=>{window.ritmoControls.loadRitmo({config_ritmo:changes});return window.ritmoControls.readRitmo();},changes);
  assert.deepEqual(read,changes);
  const f=isolatedConfig(t);assert.equal(f.config.writeServerConfigAtomic({payload:{robe:{config_ritmo:read}}}).ok,true);
  assert.deepEqual(f.reload().readServerConfigEffective().robe.config_ritmo,changes);
  await page.select('#srvRitmoAtivo','1');await page.select('#srvDayoffAtivo','1');
  await page.$eval('#srvDayoffMaxHoras',el=>el.value='25');await assert.rejects(page.evaluate(()=>window.ritmoControls.readRitmo()),/1 a 24/);
  await page.$eval('#srvDayoffMaxHoras',el=>el.value='24');await page.$eval('#srvLeveChance',el=>el.value='');await assert.rejects(page.evaluate(()=>window.ritmoControls.readRitmo()),/0 a 100/);
  await page.evaluate(()=>window.ritmoControls.loadRitmo({}));
  assert.equal(await page.$$eval('[data-ritmo-dia]',els=>els.length),7);
  if(process.env.ROBE_RHYTHM_UI_CAPTURE)await page.screenshot({path:process.env.ROBE_RHYTHM_UI_CAPTURE,fullPage:true});
 }finally{await browser.close();}
});
