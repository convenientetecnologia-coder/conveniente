'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{open,locate}=require('./messengerHistoryBanner');
function fixture(){let time=1000,clicks=0,reads=0;return {get time(){return time},get clicks(){return clicks},get reads(){return reads},options:{page:{evaluate:async()=>({present:true,found:true}),$:async()=>({click:async()=>clicks++})},assertHealthy:()=>{},clock:()=>time,sleep:async ms=>time+=ms,detect:async()=>{reads++;return time>=46000?{present:true,kind:'pin_input'}:{present:false}}}}}
test('waits 45 seconds for the existing PIN form instead of failing at five seconds',async()=>{const f=fixture(),r=await open(f.options);assert.equal(r.pin.kind,'pin_input');assert.equal(f.clicks,1);assert.equal(f.time,46000)});
test('lost chair stops reads and never creates or submits a PIN',async()=>{const f=fixture();await assert.rejects(open({...f.options,assertHealthy:()=>{if(f.time>=2000)throw Error('offline')}}),/offline/);assert.equal(f.clicks,1);assert.equal(f.reads,2)});
test('a slow unknown screen stays unconfirmed and the restore button is clicked once',async()=>{const f=fixture(),r=await open({...f.options,timeoutMs:10000});assert.equal(r.error,'history_restore_loading_timeout');assert.equal(f.clicks,1)});
test('Chrome recognizes both banner variants and excludes restore buttons inside messages',async()=>{
 const p=require('puppeteer-core'),browser=await p.launch({headless:true,executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',args:['--disable-background-networking']});
 try{const page=await browser.newPage();for(const [text,label]of [['O histórico da conversa está faltando','Inserir PIN'],['Histórico de conversas ausente.','Restaurar agora']]){await page.setContent('<section><p>'+text+'</p><button>'+label+'</button></section>');assert.deepEqual(await page.evaluate(locate,'data-test-restore'),{present:true,found:true});}
 await page.setContent('<div role="row"><span>Histórico de conversas ausente.</span><button>Restaurar agora</button></div>');assert.deepEqual(await page.evaluate(locate,'data-test-restore'),{present:false,found:false});
 }finally{await browser.close()}
});

test('Chrome ignores retained banners in hidden or clipped Messenger panes',async()=>{
 const p=require('puppeteer-core'),browser=await p.launch({headless:true,executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',args:['--disable-background-networking']});
 try{const page=await browser.newPage();
  for(const wrapper of ['aria-hidden="true"','inert','style="height:0;overflow:hidden"','style="position:absolute;left:-2000px;width:300px"']){
   await page.setContent('<section '+wrapper+'><p>O histórico da conversa está faltando</p><button>Inserir PIN</button></section><main>Marketplace</main>');
   assert.deepEqual(await page.evaluate(locate,'data-test-restore'),{present:false,found:false},wrapper);
  }
  await page.setContent('<section aria-hidden="true"><p>O histórico da conversa está faltando</p><button id="hidden">Inserir PIN</button></section><section><p>O histórico da conversa está faltando</p><button id="visible">Inserir PIN</button></section>');
  assert.equal((await page.evaluate(locate,'data-test-restore')).found,true);
  assert.equal(await page.$eval('[data-test-restore="1"]',e=>e.id),'visible');
 }finally{await browser.close()}
});
