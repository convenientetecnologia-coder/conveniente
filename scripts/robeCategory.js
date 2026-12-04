'use strict';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function wait(page,probe,{timeoutMs=90000,clock=Date.now,pause=sleep}={}){
 const budget=require('./interactionBudget').timeout(page,timeoutMs),until=clock()+budget;
 while(clock()<until){const lease=page.browser?.()?.__ctRobeRail?.operationSnapshot?.();if(lease?.healthy===false)throw Error('robe_category_proxy_unhealthy');if(await probe())return true;await pause(500)}return false;
}
function optionNode(labels){
 const norm=s=>String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/\s+/g,' ').trim();
 const wanted=labels.map(norm),visible=e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>3&&r.height>3&&s.visibility!=='hidden'&&s.display!=='none'&&!e.closest('[aria-hidden="true"]')&&e.getAttribute('aria-disabled')!=='true'};
 const nodes=[...document.querySelectorAll('[role="option"],[role="radio"],[role="menuitemradio"],[role="button"]')].filter(visible);
 for(const label of wanted){const hit=nodes.find(e=>norm(e.innerText||e.textContent)===label);if(hit)return hit}return null;
}
async function findCombo(page,label){
 const h=await page.evaluateHandle(label=>{
  const norm=s=>String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/\s+/g,' ').trim();
  return [...document.querySelectorAll('[role="combobox"]')].find(e=>{const r=e.getBoundingClientRect();return r.width>3&&r.height>3&&!e.closest('[aria-hidden="true"]')&&(norm(e.getAttribute('aria-label')).includes(norm(label))||norm(e.innerText).includes(norm(label)))})||null;
 },label);const el=h.asElement();if(!el)await h.dispose();return el;
}
async function select(page,{findCombo,applied,search=true,candidates=['Móveis','Ferramentas','Diversos','Utilidades domésticas','Venda de garagem'],clock=Date.now,pause=sleep}={}){
 let combo,input;const options={clock,pause};
 if(!await wait(page,async()=>{input=search?await page.$('input[aria-label="Categoria"][role="combobox"][type="search"]'):null;combo=input||await findCombo();return !!combo},{...options,timeoutMs:120000}))throw Error('robe_category_control_not_ready');
 await combo.click();
 let labels=input?['Diversos']:[...candidates];
 if(!input)for(let i=labels.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[labels[i],labels[j]]=[labels[j],labels[i]]}
 if(input){await input.focus();const focused=await page.evaluate(()=>document.activeElement?.getAttribute('aria-label')==='Categoria'&&document.activeElement?.getAttribute('type')==='search');if(!focused)throw Error('robe_category_focus_unconfirmed');await page.keyboard.down('Control');await page.keyboard.press('A');await page.keyboard.up('Control');await page.keyboard.press('Backspace');await input.type('Diversos',{delay:60})}
 let target=null,reopened=false;const openedAt=clock();
 if(!await wait(page,async()=>{const h=await page.evaluateHandle(optionNode,labels),el=h.asElement();if(!el){await h.dispose();
  // A lost first click can leave a closed React combo. Reopen only when the
  // control explicitly says closed; never toggle a menu that is still loading.
  if(!input&&!reopened&&clock()-openedAt>=3000){const fresh=await findCombo();if(fresh&&await fresh.evaluate(e=>e.getAttribute('aria-expanded')==='false')){reopened=true;await fresh.click();}}
  return false}target=el;return true},{...options,timeoutMs:90000}))throw Error('robe_category_options_not_ready');
 const value=await target.evaluate(el=>(el.innerText||el.textContent||'').trim());
 await target.click();await target.dispose();
 if(!await wait(page,async()=>{
  const current=input?await page.$('input[aria-label="Categoria"][role="combobox"][type="search"]'):await findCombo();
  return !!current&&await current.evaluate(el=>el.getAttribute('aria-expanded')!=='true').catch(()=>false)&&await applied(value).catch(()=>false);
 },{...options,timeoutMs:45000}))throw Error('robe_category_selection_unconfirmed');
 return {ok:true,value,method:'visible_option_confirmed'};
}
module.exports={select,wait,optionNode,findCombo};
