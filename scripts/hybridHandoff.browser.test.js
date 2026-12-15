'use strict';
// Controlled Chrome + CONNECT proxy fixture. This never logs into Facebook,
// consumes a mobile chair or publishes a listing.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),https=require('node:https'),http=require('node:http'),net=require('node:net'),vm=require('node:vm');
const puppeteer=require('puppeteer'),host=require('./accountBrowserHost'),rails=require('./robeRail'),{create}=require('./virtusProxySession');
const tls=require('./testFixtures/hybridLocalTls.json');
test('real Chrome handoff direct -> proved CONNECT proxy -> direct keeps the exact native profile and cookies, never two live roots',{timeout:120000},async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'hybrid-native-')),nome='hybrid-fixture',events=[],sockets=new Set(),connects=[];let current,session;
 const target=https.createServer(tls,(req,res)=>{res.setHeader('content-type','text/html');res.end('<title>Hybrid local fixture</title><style>body{height:5000px}</style><h1>Local network fixture</h1>')});
 await new Promise(r=>target.listen(0,'127.0.0.1',r));const port=target.address().port,url='https://localhost:'+port;
 const proxy=http.createServer();proxy.on('connect',(req,client,head)=>{
  connects.push(req.url);const dest=net.connect(port,'127.0.0.1');for(const s of [client,dest]){sockets.add(s);s.on('error',()=>{});s.once('close',()=>sockets.delete(s));}
  dest.once('connect',()=>{client.write('HTTP/1.1 200 Connection Established\r\n\r\n');if(head.length)dest.write(head);client.pipe(dest);dest.pipe(client)});client.on('close',()=>dest.destroy());dest.on('close',()=>client.destroy());
 });await new Promise(r=>proxy.listen(0,'127.0.0.1',r));
 const src=fs.readFileSync(require.resolve('./browser'),'utf8'),begin=src.indexOf('function buildAccountChromeLaunchArgs('),end=src.indexOf('\nfunction accountChromeLaunchConfig',begin);
 const argsFor=vm.runInNewContext(src.slice(begin,end)+';buildAccountChromeLaunchArgs',{browserLanguageVoice:()=>({navigatorLanguage:'pt-BR'}),process:{env:{}},String,logger:{debug(){}}});
 async function launch(proxyServer){
  assert(!current?.isConnected?.());const ownership=await host.lock(root);
  const b=await puppeteer.launch({headless:true,executablePath:require('./fileStore').findChromeStablePath(),userDataDir:root,args:[...argsFor(proxyServer,{directNetwork:!proxyServer}),'--ignore-certificate-errors','--proxy-bypass-list=<-loopback>','--disable-background-networking']});
   ownership.attach(b);b.__ctProfileOwnership=ownership;host.register(nome,b);current=b;events.push({kind:proxyServer?'proxy':'direct',pid:b.process().pid,args:b.process().spawnargs.filter(a=>/^--(?:proxy-server|no-proxy-server)/.test(a))});
   const cdp=await b.target().createCDPSession();
   try {
     const {arguments:actual}=await cdp.send('Browser.getBrowserCommandLine');
     assert(actual.includes('--optimization-guide-performance-class=8'));
     assert(actual.some(x=>x.startsWith('--disable-features=')&&x.includes('OptimizationGuideModelExecution')));
   } finally { await cdp.detach(); }
   return b;
 }
 const close=async b=>{const pid=b.process().pid;await host.closeAndWait(b);assert.throws(()=>process.kill(pid,0));events.push({kind:'exit',pid});};
 try{
  const direct=await launch(''),p=(await direct.pages())[0];await p.goto(url);await p.setCookie({name:'native_identity_fixture',value:'persistent-device',url,expires:Math.floor(Date.now()/1000)+86400});await p.evaluate(()=>localStorage.setItem('native_identity','same-profile'));
  const hop={host:'127.0.0.1',port:proxy.address().port,user:'',pass:''},lease={operationId:'fixture-operation',hop,snapshot:()=>({healthy:true}),close:async()=>events.push({kind:'release'})};
  class Client{async capabilities(){return {virtusTurns:true}}}
  let proofs=0;
  host.setWorkLifecycle(nome,{pause:async()=>events.push({kind:'pause'}),launch:async()=>{
   session=await create({nome,workOnly:true,dependencies:{allowPilot:true,config:{virtus:{proxyEnabled:false}},Client,deliveryLedger:{accountBlocked:()=>false},cp2:{ensureConfig:async()=>{},readConfig:()=>({})},rails:{...rails,proveThroughRail:async()=>{proofs++;return '{"ip":"127.0.0.1"}'}}}});
   const b=await launch(session.proxyServer);session.attach(b);return b;
  },resume:async()=>{await session.close();await launch('');events.push({kind:'resumed'})}});
  const work=await host.openWork(nome,direct,{close});assert.match(work.browser.process().spawnargs.join(' '),/--proxy-server=127\.0\.0\.1/);assert.equal(direct.isConnected(),false);
  const scope=await session.openAccountWork(async()=>lease);
  const page=(await work.browser.pages())[0];await page.goto(url+'/marketplace');
  assert.equal(await page.evaluate(()=>localStorage.getItem('native_identity')),'same-profile');assert((await page.cookies()).some(c=>c.name==='native_identity_fixture'&&c.value==='persistent-device'));
  assert(connects.length>0);assert(proofs>0);assert(session.turn.rail.trafficSnapshot().proxyDown>0);assert.equal(session.turn.rail.trafficSnapshot().directDown,0);
  const navigationPage=await work.browser.newPage();
  await navigationPage.goto(url+'/fixture');await navigationPage.close();
  assert(navigationPage.isClosed());assert.equal(page.isClosed(),false);
  await scope.close();await lease.close();await work.close();
  const back=(await current.pages())[0];await back.goto(url+'/messages');assert.equal(await back.evaluate(()=>localStorage.getItem('native_identity')),'same-profile');assert((await back.cookies()).some(c=>c.name==='native_identity_fixture'));
  assert.equal(back.url(),url+'/messages');assert.equal((await current.pages()).length,1);
  assert.equal(events.filter(e=>e.kind==='direct').length,2);assert.equal(events.filter(e=>e.kind==='proxy').length,1);assert.equal(new Set(events.filter(e=>e.kind==='proxy'||e.kind==='direct').map(e=>e.pid)).size,3);assert.equal(host.workPending(nome),false);
  console.log('HYBRID_CHROME_EVIDENCE '+JSON.stringify({events,connectCount:connects.length,cookiesPreserved:true,sameDirectory:true}));
 }finally{
  if(current)await host.closeAndWait(current);await session?.close().catch(()=>{});for(const s of sockets)s.destroy();await new Promise(r=>proxy.close(r));await new Promise(r=>target.close(r));await fs.promises.rm(root,{recursive:true,force:true,maxRetries:8,retryDelay:350});
 }
});
