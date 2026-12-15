'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const host=require('./accountBrowserHost');
const {create}=require('./globalLaunchSpacer');
const {prepare}=require('./virtusHandoffGuard');

test('local Chrome preserves a slow send, spaces two profiles, and retires only the stalled child',{timeout:100000},async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'hybrid-guard-'));
 const spacer=create({file:path.join(root,'spacer.db'),random:()=>0});
 const source=fs.readFileSync(require.resolve('./virtusDelta'),'utf8');
 const queue=vm.runInNewContext('('+source.slice(source.indexOf('function createSerialQueue(opts)'),source.indexOf('\nasync function loadCookies('))+')',{setTimeout,clearTimeout})();
 const children=[],starts=[];
 async function launch(name){
  const userDataDir=path.join(root,name),owner=await host.lock(userDataDir);
  const b=await spacer.run(name,async()=>{
   starts.push(Date.now());
   return require('puppeteer').launch({headless:true,userDataDir,executablePath:require('./fileStore').findChromeStablePath(),args:['--disable-background-networking','--no-proxy-server']});
  });
  owner.attach(b);b.__ctProfileOwnership=owner;children.push(b);host.register(name,b);
  return b;
 }
 try{
  const direct=await launch('local-one'),second=await launch('local-two');
  const meter=require('./chromeLoadGuard').create();
  assert.equal(await meter.sample(direct),null);
  await new Promise(resolve=>setTimeout(resolve,300));
  const measurement=await meter.sample(direct);
  assert.equal(measurement.root,direct.process().pid);
  assert(Number.isFinite(measurement.cpu)&&measurement.top>0);
  t.diagnostic('Chrome CPU '+JSON.stringify(measurement));
  assert(starts[1]-starts[0]>=4000);
  const page=(await direct.pages())[0];
  await page.setContent('<input id="reply">');
  const events=[];
  const sending=queue(async()=>{
   await page.type('#reply','mensagem local',{delay:50});
   assert.equal(await page.$eval('#reply',e=>e.value),'mensagem local');events.push('sent');
  },{priority:'reply',propagateError:true});
  await new Promise(setImmediate);
  const held=await prepare({runners:[queue],purpose:'id'});
  assert.equal(held.ok,true);await sending;assert.deepEqual(events,['sent']);held.release();
  const realClose=direct.close.bind(direct);
  direct.close=()=>new Promise(()=>{});
  const pid=direct.process().pid,begin=Date.now();
  try{await host.closeAndWait(direct,{graceMs:25000,timeoutMs:40000});}
  finally{direct.close=realClose;}
  const elapsed=Date.now()-begin;
  assert(elapsed>=25000);assert.throws(()=>process.kill(pid,0));assert.equal(fs.existsSync(direct.__ctProfileOwnership.file),false);
  const otherPage=(await second.pages())[0];assert.equal(await otherPage.evaluate(()=>6*7),42);
  const ws=second.wsEndpoint();
  await second.disconnect();
  const adopted=await require('puppeteer').connect({browserWSEndpoint:ws});
  children.push(adopted);
  host.reconnect('local-two',second,adopted);
  assert.equal(host.retireDisconnected('local-two',second),false);
  assert.equal(await (await adopted.pages())[0].evaluate(()=>6*7),42);
  await host.closeAndWait(adopted);
  assert.equal(fs.existsSync(second.__ctProfileOwnership.file),false);
  console.log(JSON.stringify({gapMs:starts[1]-starts[0],exitAfterMs:elapsed,otherBrowserAlive:true,sendCompleted:true}));
 }finally{
  await Promise.allSettled(children.filter(b=>b.isConnected()).map(b=>b.close()));
  spacer.close();
  fs.rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:400});
 }
});
test('dead worker recovery validates token, process birth and exact directory even for siblings',{skip:process.platform!=='win32',timeout:70000},async t=>{
 const {recoverOrphan}=require('./recoverProfileOrphan');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'orphan verification ')),children=[];
 const before=Date.now();
 async function launch(name){
  const folder=path.join(root,name);
  const b=await require('puppeteer').launch({headless:true,userDataDir:folder,executablePath:require('./fileStore').findChromeStablePath(),args:['--disable-background-networking']});
  children.push(b);return {b,folder,pid:b.process().pid};
 }
 try{
  const one=await launch('fixture'),sibling=await launch('fixture-2');
  const file=path.join(one.folder,'.conveniente-browser-owner.json');
  const evidence={file,token:'test-fixture',notBefore:before,notAfter:Date.now()};
  const record=pid=>fs.writeFileSync(file,JSON.stringify({token:evidence.token,chromePid:pid,ownerPid:9999999,at:before}));
  record(sibling.pid);
  await assert.rejects(recoverOrphan(sibling.pid,one.folder,evidence),/unconfirmed/);
  record(one.pid);
  await assert.rejects(recoverOrphan(one.pid,one.folder,{...evidence,token:'wrong'}),/unconfirmed/);
  await assert.rejects(recoverOrphan(one.pid,one.folder,{...evidence,notAfter:before-60000,notBefore:before-80000}),/unconfirmed/);
  assert.equal(await (await one.b.pages())[0].evaluate(()=>1),1);
  const owned=await host.lock(one.folder,{recoverOrphan});
  assert.throws(()=>process.kill(one.pid,0));
  assert.equal(await (await sibling.b.pages())[0].evaluate(()=>42),42);
  assert.equal(owned.release(),true);
 }finally{
  await Promise.allSettled(children.map(b=>b.close()));
  await fs.promises.rm(root,{recursive:true,force:true,maxRetries:8,retryDelay:300});
 }
});
