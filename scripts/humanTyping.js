'use strict';
const cadence=require('./uiCadence'),lease=require('./interactionLease');
const NEIGHBORS={q:'wa',w:'qase',e:'wsdr',r:'edft',t:'rfgy',y:'tghu',u:'yhji',i:'ujko',o:'iklp',p:'ol',a:'qwsz',s:'awedxz',d:'serfcx',f:'drtgvc',g:'ftyhbv',h:'gyujnb',j:'huikmn',k:'jiolm',l:'kop',z:'asx',x:'zsdc',c:'xdfv',v:'cfgb',b:'vghn',n:'bhjm',m:'njk'};
const integer=(min,max,random)=>min+Math.floor(Math.max(0,Math.min(1-Number.EPSILON,Number(random())||0))*(max-min+1));
function plan(text,{random=Math.random,allowTypo=true,typoChance=.05}={}){
 const chars=Array.from(String(text??'')),keys=chars.map(char=>({char,delay:/[^\x00-\x7f]|[.,!?;:]/u.test(char)?integer(210,260,random):integer(90,260,random)}));
 const thoughts=[];let words=0,target=integer(5,10,random);
 for(let i=0;i<keys.length;i++)if(/\S/u.test(keys[i].char)&&(!keys[i+1]||/\s/u.test(keys[i+1].char))){
  if(++words>=target&&i<keys.length-1){thoughts.push({after:i,ms:integer(1500,4500,random)});words=0;target=integer(5,10,random);}
 }
 const typos=[],eligible=keys.map((k,i)=>NEIGHBORS[k.char.toLowerCase()]?i:-1).filter(i=>i>=0);
 if(allowTypo&&eligible.length&&random()<typoChance){const index=eligible[integer(0,eligible.length-1,random)],char=keys[index].char,neighbors=NEIGHBORS[char.toLowerCase()];let wrong=neighbors[integer(0,neighbors.length-1,random)];if(char===char.toUpperCase())wrong=wrong.toUpperCase();typos.push({index,wrong,ms:integer(300,700,random)});}
 // Five characters per standard word. Slow down fast draws without extending
 // a key beyond 260ms; thought pauses are separate and are never multiplied 8x.
 let total=()=>keys.reduce((a,k)=>a+k.delay,0)+thoughts.reduce((a,p)=>a+p.ms,0)+typos.reduce((a,t)=>a+t.ms,0);
 let missing=Math.max(0,Math.ceil(chars.length*60000/(5*55))-total());
 for(let i=keys.length-1;i>=0&&missing>0;i--){const add=Math.min(260-keys[i].delay,missing);keys[i].delay+=add;missing-=add;}
 let excess=Math.max(0,total()-Math.floor(chars.length*60000/(5*35)));
 for(const thought of thoughts){const take=Math.min(thought.ms-1500,excess);thought.ms-=take;excess-=take;}
 for(const key of keys){const min=/[^\x00-\x7f]|[.,!?;:]/u.test(key.char)?210:90;const take=Math.min(key.delay-min,excess);key.delay-=take;excess-=take;}
 return {keys,thoughts,typos,durationMs:total(),ppm:chars.length?chars.length*60000/(5*total()):0};
}
async function type(page,text,{random=Math.random,clock=Date.now,sleep=ms=>new Promise(r=>setTimeout(r,ms)),guard=()=>lease.assert(page),signal,keyboard=page.keyboard,write,beforeKey=async()=>{},allowTypo=true,typoChance=.05,onEvent=()=>{}}={}){
 const prepared=plan(text,{random,allowTypo,typoChance}),started=clock();
 const check=()=>{signal?.throwIfAborted();guard();if(page?.isClosed?.())throw Error('typing_page_closed');};
 const wait=ms=>cadence.wait(page,ms,{clock,sleep,signal,guard:check});
 check();if(require('./interactionBudget').timeout(page,Infinity,clock())<prepared.durationMs+1000)throw Error('ui_cadence_budget_insufficient');
 const thoughts=new Map(prepared.thoughts.map(p=>[p.after,p.ms])),typos=new Map(prepared.typos.map(p=>[p.index,p]));
 const key=async char=>{check();await beforeKey();check();if(char==='\n'){await keyboard.down('Shift');try{await keyboard.press('Enter')}finally{await keyboard.up('Shift')}}else await (write?write(char):keyboard.type(char,{delay:0}));check();};
 for(let i=0;i<prepared.keys.length;i++){
  const k=prepared.keys[i],typo=typos.get(i);await wait(k.delay);
  if(typo){await key(typo.wrong);await wait(typo.ms);check();await beforeKey();check();await keyboard.press('Backspace');check();}
  await key(k.char);if(thoughts.has(i))await wait(thoughts.get(i));
 }
 const result={ok:true,mode:'cadenced_character',chars:prepared.keys.length,thoughtPauses:prepared.thoughts.length,correctedTypos:prepared.typos.length,elapsedMs:clock()-started};
 try{onEvent({event:'typing_cadence_done',...result});}catch{}return result;
}
module.exports={plan,type};
