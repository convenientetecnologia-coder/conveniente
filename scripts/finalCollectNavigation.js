'use strict';
function matches(raw,target){try{const u=new URL(raw);return /(^|\.)facebook\.com$|(^|\.)messenger\.com$/.test(u.hostname)&&new RegExp('^/(?:messages/)?(?:e2ee/)?t/'+target+'/?$').test(u.pathname)}catch{return false}}
function inspect(target){
 const matched=new RegExp('^/(?:messages/)?(?:e2ee/)?t/'+target+'/?$').test(location.pathname);
 if(!matched||document.readyState==='loading'||!document.body||navigator.onLine!==true)return false;
 const visible=e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>2&&r.height>2&&s.display!=='none'&&s.visibility!=='hidden'&&!e.closest('[aria-hidden="true"]')};
 const text=String(document.body.innerText||'').toLowerCase();if(/err_internet_disconnected|err_proxy_connection_failed|sem conex[aã]o com a internet|you are offline|you're offline/.test(text))return false;
 const grids=[...document.querySelectorAll('[role="grid"],[role="log"]')].filter(g=>visible(g)&&!g.querySelector('a[href*="/messages/t/"],a[href*="/messages/e2ee/t/"]'));
 return grids.some(g=>g.getAttribute('aria-busy')!=='true'&&![...g.querySelectorAll('[aria-busy="true"],[role="progressbar"]')].some(visible)&&[...g.querySelectorAll('[dir="auto"]')].some(e=>visible(e)&&String(e.innerText||'').trim()));
}
async function open(page,{target,expiresAt,urls,assertLease=()=>require('./interactionLease').assert(page),clock=Date.now}={}){
 if(!/^\d{12,20}$/.test(target)||expiresAt-clock()<2500)throw Error('final_collect_invalid_or_expired');
 if(page.__virtusDeltaHumanHold)throw Error('final_collect_human_hold');assertLease();
 // A loaded target thread is reused. Otherwise navigate once directly to the
 // known thread, not through sidebar hydration / Marketplace filter / scrolling.
 if(matches(page.url(),target)&&await page.evaluate(inspect,target))return {ok:true,navigated:false};
 const url=(urls||[]).find(u=>matches(u,target));if(!url)throw Error('final_collect_target_url_invalid');
 try{await page.goto(url,{waitUntil:'domcontentloaded',timeout:Math.max(1,Math.min(15000,expiresAt-clock()-2500))})}catch(e){if(e.name!=='TimeoutError')throw e}
 assertLease();if(!matches(page.url(),target))throw Error('final_collect_target_not_open');
 return {ok:true,navigated:true};
}
module.exports={open,inspect,matches};
