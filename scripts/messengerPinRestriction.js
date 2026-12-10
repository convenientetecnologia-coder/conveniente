'use strict';
function inspect(){
 const norm=t=>String(t||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/\s+/g,' ').trim();
 const visible=e=>{
  const r=e.getBoundingClientRect(),s=getComputedStyle(e);
  if(r.width<=2||r.height<=2||s.display==='none'||s.visibility==='hidden'||s.opacity==='0'||e.getAttribute('aria-hidden')==='true'||e.closest?.('[aria-hidden="true"],[inert],[hidden]'))return false;
  if(!Number.isFinite(r.left))return true;
  let left=Math.max(0,r.left),top=Math.max(0,r.top),right=Math.min(innerWidth,r.right),bottom=Math.min(innerHeight,r.bottom);
  for(let parent=e.parentElement;parent;parent=parent.parentElement){
   const ps=getComputedStyle(parent),pr=parent.getBoundingClientRect();
   if(/hidden|auto|scroll|clip/.test(ps.overflowX)){left=Math.max(left,pr.left+parent.clientLeft);right=Math.min(right,pr.left+parent.clientLeft+parent.clientWidth)}
   if(/hidden|auto|scroll|clip/.test(ps.overflowY)){top=Math.max(top,pr.top+parent.clientTop);bottom=Math.min(bottom,pr.top+parent.clientTop+parent.clientHeight)}
  }
  if(right-left<=2||bottom-top<=2)return false;
  const hit=document.elementFromPoint((left+right)/2,(top+bottom)/2);return !!hit&&(hit===e||e.contains(hit));
 };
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
