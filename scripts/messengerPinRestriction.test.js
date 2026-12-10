'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),{inspect}=require('./messengerPinRestriction');
function probe({text,label='Criar novo backup',row=false,hidden=false}={}){const body={},panel={innerText:text,parentElement:body,getBoundingClientRect:()=>({width:400,height:300}),getAttribute:()=>null,querySelector:()=>null},button={innerText:label,parentElement:panel,getBoundingClientRect:()=>({width:200,height:40}),getAttribute:()=>null,closest:()=>row?{}:null};return vm.runInNewContext('('+inspect.toString()+')()',{document:{body,querySelectorAll:()=>[button]},getComputedStyle:()=>({display:hidden?'none':'block',visibility:'visible',opacity:'1'})})}
test('actual exhausted PIN and cooldown variants are recognized with their own recovery controls',()=>{assert.equal(probe({text:'PIN incorreto inserido muitas vezes. Criar novo backup'}).kind,'pin_attempts_exhausted');assert.equal(probe({text:'Você pode tentar novamente em 1 hora, 50 minutos. Você tem mais 1 tentativa para inserir o PIN.',label:'Usar código de uso único'}).kind,'pin_retry_cooldown')});
test('message contents, unrelated backup and hidden controls cannot produce a PIN restriction',()=>{for(const p of [{text:'PIN incorreto inserido muitas vezes',row:true},{text:'Um backup normal'},{text:'PIN incorreto inserido muitas vezes',label:'Outro botão'},{text:'PIN incorreto inserido muitas vezes',hidden:true}])assert.equal(probe(p).present,false)});

test('Chrome detects both observed card layouts without dialogs and excludes message copies and hidden controls',async()=>{
 const p=require('puppeteer-core'),browser=await p.launch({headless:true,executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',args:['--disable-background-networking']});
 try{const page=await browser.newPage();
  await page.setContent('<main><section><h2>PIN incorreto inserido muitas vezes</h2><p>Ao criar um novo backup, você salva as mensagens deste dispositivo.</p><div role="button" aria-label="Criar novo backup" tabindex="0"><span>Criar novo backup</span></div></section></main>');assert.equal((await page.evaluate(inspect)).kind,'pin_attempts_exhausted');
  await page.setContent('<main><section><h2>Você pode tentar novamente em 1 hora, 50 minutos, 55 segundos</h2><p>Você tem mais 1 tentativa para inserir o PIN.</p><button>Usar código de uso único</button></section></main>');assert.equal((await page.evaluate(inspect)).kind,'pin_retry_cooldown');
  for(const html of ['<div role="row"><h2>PIN incorreto inserido muitas vezes</h2><button>Criar novo backup</button></div>','<section style="display:none"><h2>PIN incorreto inserido muitas vezes</h2><button>Criar novo backup</button></section>','<div role="row">PIN incorreto inserido muitas vezes</div><button>Criar novo backup</button>']){await page.setContent(html);assert.equal((await page.evaluate(inspect)).present,false);}
  for(const wrapper of ['aria-hidden="true"','inert','style="height:0;overflow:hidden"','style="position:absolute;left:-2000px;width:300px"']){
   await page.setContent('<section '+wrapper+'><h2>PIN incorreto inserido muitas vezes</h2><button>Criar novo backup</button></section><main>Marketplace</main>');
   assert.equal((await page.evaluate(inspect)).present,false,wrapper);
  }
 }finally{await browser.close()}
});
