'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
test('real Virtus typing path writes exact multiline text, corrects its typo and aborts on quarantine',{timeout:30000},async()=>{
 const browser=await require('puppeteer').launch({headless:true,executablePath:require('./fileStore').findChromeStablePath(),args:['--disable-background-networking']});
 try{
  const page=(await browser.pages())[0];await page.setContent('<textarea></textarea>');
  await page.focus('textarea');let clock=100000;
  const source=fs.readFileSync(require.resolve('./virtusDelta'),'utf8'),a=source.indexOf('async function typeHumanized('),b=source.indexOf('async function scrollSidebarShort(',a);
  const type=vm.runInNewContext(source.slice(a,b)+';typeHumanized',{
   require:id=>id==='./humanTyping'?{type:(p,text,options)=>require('./humanTyping').type(p,text,{...options,random:()=>0,clock:()=>clock,sleep:async ms=>{clock+=ms}})}:id==='./provisionAudit'?{append(){}}:require(id)
  });
  const text='Olá este é um teste local com pausas\nSegunda linha';
  const out=await type(page,text);assert.equal(out.mode,'cadenced_character');assert.equal(out.correctedTypos,1);
  assert.equal(await page.$eval('textarea',e=>e.value),text);assert(out.thoughtPauses>0);
  await page.$eval('textarea',e=>e.value='');let keys=0;
  const original=page.keyboard.type.bind(page.keyboard);
  page.keyboard.type=async(...args)=>{await original(...args);if(++keys===3)browser.__ctAccountQuarantine={until:Date.now()+3600000};};
  await assert.rejects(type(page,'Texto que deve ser interrompido'),/account_rate_limited/);
  assert.equal(keys,3);assert((await page.$eval('textarea',e=>e.value)).length<10);
 }finally{await browser.close();}
});
