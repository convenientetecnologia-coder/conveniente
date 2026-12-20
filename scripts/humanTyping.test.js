'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const typing=require('./humanTyping');
test('typing plan uses bounded keys, real thought pauses and corrected neighboring-key typos',()=>{
 const plan=typing.plan('Estamos disponíveis para conversar sobre as opções da sua casa agora mesmo.',{random:()=>0,allowTypo:true});
 assert(plan.keys.every(x=>x.delay>=90&&x.delay<=260));
 assert(plan.thoughts.length>0);assert(plan.thoughts.every(x=>x.ms>=1500&&x.ms<=4500));
 assert.equal(plan.typos.length,1);assert.notEqual(plan.typos[0].wrong,plan.keys[plan.typos[0].index].char);
 assert(plan.ppm<=55);assert(plan.ppm>=35);
});
test('the real typer writes the exact text and never sends Enter to submit a message',async()=>{
 let now=0,value='',pressed=[],aborted=false;
 const keyboard={type:async c=>{value+=c},press:async key=>{pressed.push(key);if(key==='Backspace')value=value.slice(0,-1);if(key==='Enter')value+='\n'},down:async k=>pressed.push('down:'+k),up:async k=>pressed.push('up:'+k)};
 const out=await typing.type({keyboard,browser:()=>null,isClosed:()=>false},'Olá mundo\nTudo certo',{random:()=>0,clock:()=>now,sleep:async ms=>{now+=ms},guard:()=>{if(aborted)throw Error('stop')},allowTypo:true});
 assert.equal(value,'Olá mundo\nTudo certo');assert.equal(out.mode,'cadenced_character');assert(pressed.includes('Backspace'));assert(pressed.includes('down:Shift'));assert(pressed.includes('up:Shift'));
});
test('quarantine cancels during a thought pause before another key',async()=>{
 let now=0,n=0;const page={keyboard:{type:async()=>n++,press:async()=>{},down:async()=>{},up:async()=>{}},browser:()=>null};
 await assert.rejects(typing.type(page,'um dois três quatro cinco seis sete oito nove dez',{clock:()=>now,random:()=>0.5,sleep:async ms=>{now+=ms},guard:()=>{if(now>=1000)throw Error('rate_limited')},allowTypo:false}),/rate_limited/);assert(now<1300);assert(n<12);
});
