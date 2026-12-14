'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),http=require('node:http');
const identity=require('./importedPcIdentity');
const source=fs.readFileSync(require.resolve('./browser'),'utf8');
function realPatch(manifest){
 const a=source.indexOf('async function patchPage('),b=source.indexOf('\nfunction resolvePatchCoordsForProfile',a);
 const h=source.indexOf('function installAccountFingerprintHooks('),j=source.indexOf('\nasync function persistAlignedUa',h);
 const locale={timezone:'UTC',navigatorLanguage:'en-US'};
 return vm.runInNewContext(source.slice(h,j)+'\n'+source.slice(a,b)+';patchPage',{
  require,manifestStore:{read:async()=>manifest},gatewayProxy:{resolveProxyForProfile:()=>({})},
  resolveLocaleByCountry:()=>locale,resolveServerCountryLocale:()=>locale,
  ensureFingerprintProfileState:async()=>identity.runtime(manifest,locale)?.hooks||{seed:1,...locale,navigatorLanguages:['en-US'],deviceMemory:8,maxTouchPoints:0,canvasNoise:0,audioNoise:0},
  syncStealthVoiceForAccount(){},browserLanguageVoice:()=>({navigatorLanguage:'en-US',navigatorLanguages:['en-US'],acceptLanguage:'en-US'}),
  fileStore:{alignUaToInstalledChrome(ua){if(manifest.pcIdentitySource)throw Error('must not replace imported UA');return {uaString:ua,uaCh:null,changed:false}}},
  chromeHeapFaxina:{withEphemeralCdpSession:async(page,fn)=>{const client=await page.createCDPSession();try{return await fn(client)}finally{await client.detach()}}},
  provisionAudit:{append(){}},process,logger:{warn(){}},String,Number,Date
 });
}
test('real Chrome exposes the imported PC identity after initial navigation and reload',{timeout:60000},async()=>{
 const fp={viewport:{width:1536,height:864},dpr:1.25,hardwareConcurrency:12,deviceMemory:16,maxTouchPoints:0,platform:'Win32',uaString:'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.8078.80 Safari/537.36'};
 const anti={seed:1987,cohortId:'supplier-cohort',webglVendor:'Supplier vendor',webglRenderer:'Supplier renderer',canvasNoise:3,audioNoise:0.00004,navigatorLanguage:'pt-BR',timezone:'America/Sao_Paulo'};
 const man={nome:'synthetic-pc',userDataDir:'synthetic',...identity.fromImport({accountFp:fp,antiDetect:anti})};
 const server=http.createServer((req,res)=>{res.setHeader('Content-Type','text/html');res.end('<!doctype html><title>PC identity fixture</title><p>Local fixture</p>')});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 let browser;try{
  browser=await require('./browser').accountPuppeteer.launch({headless:true,executablePath:require('./fileStore').findChromeStablePath(),args:['--no-sandbox']});
  const page=await browser.newPage();await realPatch(man)(man.nome,page,null);
  await page.goto('http://127.0.0.1:'+server.address().port);
  for(let pass=0;pass<2;pass++){
   const observed=await page.evaluate(()=>{
    const gl=document.createElement('canvas').getContext('webgl');
    const audio=new AudioBuffer({length:128,sampleRate:48000,numberOfChannels:2});
    const first=Array.from(audio.getChannelData(0)),again=Array.from(audio.getChannelData(0)),destination=new Float32Array(12);
    audio.copyFromChannel(destination,0,4);
    const copyFirstBuffer=new AudioBuffer({length:128,sampleRate:48000,numberOfChannels:2}),copyFirst=new Float32Array(12);copyFirstBuffer.copyFromChannel(copyFirst,0,4);
    return {audioStable:first.every((v,i)=>v===again[i]),audioCopyStable:Array.from(destination).every((v,i)=>v===first[i+4])&&Array.from(copyFirst).every((v,i)=>v===copyFirstBuffer.getChannelData(0)[i+4]),audioHasNoise:first.some(v=>v!==0),seed:window.__convenienteFpCfg.seed,ua:navigator.userAgent,hw:navigator.hardwareConcurrency,memory:navigator.deviceMemory,touch:navigator.maxTouchPoints,platform:navigator.platform,lang:navigator.language,tz:Intl.DateTimeFormat().resolvedOptions().timeZone,width:innerWidth,height:innerHeight,dpr:devicePixelRatio,screenWidth:screen.width,screenHeight:screen.height,vendor:gl?.getParameter(37445),renderer:gl?.getParameter(37446),major:navigator.userAgentData?.brands.find(x=>x.brand==='Google Chrome')?.version};
   });
   assert.deepEqual(observed,{audioStable:true,audioCopyStable:true,audioHasNoise:true,seed:anti.seed,ua:fp.uaString,hw:12,memory:16,touch:0,platform:'Win32',lang:'pt-BR',tz:'America/Sao_Paulo',width:1536,height:864,dpr:1.25,screenWidth:1536,screenHeight:864,vendor:anti.webglVendor,renderer:anti.webglRenderer,major:'156'});
   if(pass===0)await page.reload();
  }
  assert.deepEqual(man.fp,fp);assert.deepEqual(man.antiDetect,anti);
 }finally{if(browser)await browser.close();await new Promise(resolve=>server.close(resolve))}
});

test('legacy accounts also use their own saved viewport in existing and work tabs',{timeout:60000},async()=>{
 let browser;try{
  browser=await require('./browser').accountPuppeteer.launch({headless:true,executablePath:require('./fileStore').findChromeStablePath(),args:['--no-sandbox']});
  for(const viewport of [{width:1280,height:720},{width:1536,height:864}]){
   const man={nome:'legacy-fixture',userDataDir:'fixture',uaString:'Mozilla/5.0 Chrome/156.0.0.0 Safari/537.36',fp:{viewport,dpr:1.25,hardwareConcurrency:8}};
   for(let tab=0;tab<2;tab++){
    const page=await browser.newPage();await realPatch(man)(man.nome,page,null);await page.goto('data:text/html,<main>Fixture</main>');
    assert.deepEqual(await page.evaluate(()=>({width:innerWidth,height:innerHeight,dpr:devicePixelRatio})),{...viewport,dpr:1.25});await page.reload();
    assert.deepEqual(await page.evaluate(()=>({width:innerWidth,height:innerHeight,dpr:devicePixelRatio})),{...viewport,dpr:1.25});await page.close();
   }
  }
 }finally{await browser?.close();}
});
