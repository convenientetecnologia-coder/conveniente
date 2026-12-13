'use strict';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function wait(page,probe,{timeoutMs=90000,clock=Date.now,pause=sleep,field='category'}={}){
 const budget=require('./interactionBudget').timeout(page,timeoutMs),until=clock()+budget;
 while(clock()<until){const lease=page.browser?.()?.__ctRobeRail?.operationSnapshot?.();if(lease?.healthy===false)throw Error(`robe_${field}_proxy_unhealthy`);if(await probe())return true;await pause(500)}return false;
}
function optionNode(labels, trigger, field){
 const norm=s=>String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/\s*[-\u2010-\u2014]\s*/g,' - ').replace(/\s+/g,' ').trim();
 const wanted=labels.map(norm),visible=e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>3&&r.height>3&&s.visibility!=='hidden'&&s.display!=='none'&&!e.closest('[hidden],[aria-hidden="true"],[inert]')&&!e.disabled&&e.getAttribute('aria-disabled')!=='true'};
 const ownedIds = [trigger?.getAttribute('aria-controls'), trigger?.getAttribute('aria-owns')].filter(Boolean).join(' ').split(/\s+/).filter(Boolean);
 const roots = ownedIds.length ? ownedIds.map(id=>document.getElementById(id)).filter(Boolean) : [document];
 const selector='[role="option"],[role="radio"],[role="menuitemradio"],[role="menuitem"],[role="button"],button';
 const nodes = [...new Set(roots.flatMap(root=>Array.from(root.querySelectorAll(selector))))].filter(visible);
 for (const label of wanted) {
   const matches = nodes.filter(e=>e!==trigger&&(norm(e.getAttribute('aria-label'))===label||norm(e.innerText||e.textContent)===label));
   const leaves = matches.filter(e=>!matches.some(other=>other!==e&&e.contains(other)));
   if (leaves.length===1 || (leaves.length && field!=='condition')) return leaves[0];
 }
 return null;
}
async function findCombo(page,label){
 const h=await page.evaluateHandle(label=>{
  const norm=s=>String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/\s+/g,' ').trim();
  const named = norm(label);
  const selector = named==='condicao' ? '[role="combobox"],button[aria-haspopup],[role="button"][aria-haspopup]' : '[role="combobox"]';
  const options = [...document.querySelectorAll(selector)].filter(e=>{
    const r=e.getBoundingClientRect();
    return r.width>3&&r.height>3&&getComputedStyle(e).visibility!=='hidden'&&!e.disabled&&!e.closest('[hidden],[aria-hidden="true"],[inert]')&&e.getAttribute('aria-disabled')!=='true';
  });
  const hasLabel=e=>[e.getAttribute('aria-label'),e.querySelector('span')?.innerText,(e.innerText||'').split('\n')[0]].some(value=>norm(value)===named);
  if (named==='condicao') return options.find(hasLabel)||options.find(e=>norm(e.innerText).startsWith(named+' '))||null;
  return options.find(hasLabel)||options.find(e=>norm(e.getAttribute('aria-label')).includes(named)||norm(e.innerText).includes(named))||null;
 },label);const el=h.asElement();if(!el)await h.dispose();return el;
}
async function conditionApplied(page, value) {
 const current = await findCombo(page, 'Condição');
 if (!current) return false;
 try {
   return await current.evaluate((element, selected) => {
     const normalize = text => String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g,'')
       .toLowerCase().replace(/\s*[-\u2010-\u2014]\s*/g,' - ').replace(/\s+/g,' ').trim()
       .replace(/^condicao\s*:?\s*/, '');
     return element.getAttribute('aria-expanded') !== 'true' &&
       [element.value,element.getAttribute('aria-valuetext'),element.getAttribute('aria-label'),element.innerText]
         .some(text => normalize(text) === normalize(selected));
   },value);
 } finally { await current.dispose(); }
}
async function select(page,{findCombo,applied,search=true,field='category',candidates=['Móveis','Ferramentas','Diversos','Utilidades domésticas','Venda de garagem'],clock=Date.now,pause=sleep}={}){
 let combo,input;const options={clock,pause,field};
 if(!await wait(page,async()=>{input=search?await page.$('input[aria-label="Categoria"][role="combobox"][type="search"]'):null;combo=input||await findCombo();return !!combo},{...options,timeoutMs:120000}))throw Error(`robe_${field}_control_not_ready`);
 await combo.click();
 let labels=input?['Diversos']:[...candidates];
 if(!input)for(let i=labels.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[labels[i],labels[j]]=[labels[j],labels[i]]}
 if(input){await input.focus();const focused=await page.evaluate(()=>document.activeElement?.getAttribute('aria-label')==='Categoria'&&document.activeElement?.getAttribute('type')==='search');if(!focused)throw Error('robe_category_focus_unconfirmed');await page.keyboard.down('Control');await page.keyboard.press('A');await page.keyboard.up('Control');await page.keyboard.press('Backspace');await input.type('Diversos',{delay:60})}
 let target=null,reopened=false;const openedAt=clock();
 if(!await wait(page,async()=>{const h=await page.evaluateHandle(optionNode,labels,combo,field),el=h.asElement();if(!el){await h.dispose();
  // A lost first click can leave a closed React combo. Reopen only when the
  // control explicitly says closed; never toggle a menu that is still loading.
  if(!input&&!reopened&&clock()-openedAt>=3000){const fresh=await findCombo();if(fresh&&await fresh.evaluate(e=>e.getAttribute('aria-expanded')==='false')){reopened=true;combo=fresh;await fresh.click();}}
  return false}target=el;return true},{...options,timeoutMs:90000}))throw Error(`robe_${field}_options_not_ready`);
 const display = await target.evaluate(el=>({label:el.getAttribute('aria-label'),text:(el.innerText||el.textContent||'').trim()}));
 const normalize = s=>String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/\s*[-\u2010-\u2014]\s*/g,' - ').replace(/\s+/g,' ').trim();
 const value = labels.find(x=>[display.label,display.text].some(y=>normalize(y)===normalize(x)));
 if (!value) { await target.dispose(); throw Error(`robe_${field}_option_changed`); }
 require('./interactionLease').assert(page);
 await target.click();await target.dispose();
 if(!await wait(page,async()=>{
  const current=input?await page.$('input[aria-label="Categoria"][role="combobox"][type="search"]'):await findCombo();
  return !!current&&await current.evaluate(el=>el.getAttribute('aria-expanded')!=='true').catch(()=>false)&&await applied(value).catch(()=>false);
 },{...options,timeoutMs:45000}))throw Error(`robe_${field}_selection_unconfirmed`);
 return {ok:true,value,method:'visible_option_confirmed'};
}
module.exports={select,wait,optionNode,findCombo,conditionApplied};
