'use strict';
function inspect(){
 const norm=t=>String(t||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/\s+/g,' ').trim();
 const visible=e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>2&&r.height>2&&s.display!=='none'&&s.visibility!=='hidden'&&s.opacity!=='0'&&e.getAttribute('aria-hidden')!=='true'};
 for(const button of document.querySelectorAll('button,[role="button"]')){
  if(!visible(button)||button.closest('[role="row"],[role="feed"],[contenteditable="true"]'))continue;
  const label=norm(button.getAttribute('aria-label')||button.innerText||button.textContent);
  if(!['usar codigo de uso unico','use a one-time code','criar novo backup','create new backup','create a new backup'].includes(label))continue;
  for(let parent=button.parentElement,n=0;parent&&parent!==document.body&&n<10;parent=parent.parentElement,n++){
   if(!visible(parent)||parent.querySelector('[role="row"],[role="feed"],[contenteditable="true"]'))continue;
   const text=norm(parent.innerText||parent.textContent);if(text.length>2200)continue;
   if(/pin incorreto inserido muitas vezes|incorrect pin (?:entered )?too many times|too many incorrect pin/.test(text))return {present:true,kind:'pin_attempts_exhausted'};
   if(/pin/.test(text)&&/(?:tentar novamente em|try again in)/.test(text)&&/(?:tentativa|attempt)/.test(text))return {present:true,kind:'pin_retry_cooldown'};
  }
 }
 return {present:false};
}
async function detect(page){require('./interactionLease').assert(page);return await page.evaluate(inspect)||{present:false}}
module.exports={inspect,detect};
