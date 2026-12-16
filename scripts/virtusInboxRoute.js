'use strict';
function outsideInbox(url){
 try{const u=new URL(url);return /(^|\.)facebook\.com$/.test(u.hostname)&&/^\/(?:index\.php|home\.php|marketplace)?\/?$/.test(u.pathname)}catch{return false}
}
async function restore({page,healthCheck,onRecovery=()=>{}}){
 if(!outsideInbox(page.url()))return {navigated:false};
 // Never bypass an account restriction or navigate an unrelated work tab.
 if(typeof healthCheck!=='function')throw Error('virtus_inbox_route_health_required');
 const health=await healthCheck(page);
 if(!health?.ok)return {navigated:false,blocked:health};
 onRecovery({reason:'messages_route_lost',fromPath:new URL(page.url()).pathname});
 require('./interactionLease').assert(page);await page.goto('https://www.facebook.com/messages/',{waitUntil:'domcontentloaded',timeout:120000});
 return {navigated:true};
}

// Only the current direct Virtus page can recover. Never follow an arbitrary
// redirect, touch a work tab or turn a URL transition into proof of a read.
function directPage(value){
 try {
  const u=new URL(value);
  if(u.protocol!=='https:'||u.port||u.username||u.password)return 'other';
  if(/^(?:www\.|web\.|m\.)?facebook\.com$/.test(u.hostname)){
   if(/^\/messages(?:\/|$)/.test(u.pathname))return 'inbox';
   if(outsideInbox(value))return 'landing';
  }
  if(/^(?:www\.)?messenger\.com$/.test(u.hostname)&&/^\/(?:(?:t|e2ee|messages|marketplace)(?:\/|$)|$)/.test(u.pathname))return 'inbox';
 }catch{}
 return 'other';
}

async function directHealth(page){
 const gate=await page.evaluate(require('./accountSecurityGate').inspect);
 if(gate?.state!=='none')return {ok:false};
 // Require the authenticated shell. Do not dismiss dialogs or change flags.
 const usable=await page.evaluate(()=>{
  const shown=el=>{const r=el.getBoundingClientRect(),s=getComputedStyle(el);return r.width>2&&r.height>2&&s.visibility!=='hidden'&&s.display!=='none'&&!el.closest('[inert],[aria-hidden="true"]')};
  const any=selector=>[...document.querySelectorAll(selector)].some(shown);
  return document.readyState!=='loading'&&!any('input[type="password"],input[autocomplete="one-time-code"],[aria-modal="true"],[role="dialog"],iframe[src*="captcha"]')&&
   any('a[href^="/messages/"],a[href^="https://www.facebook.com/messages/"],[role="navigation"] [aria-label="Messenger"],[role="banner"] [aria-label="Messenger"]');
 });
 return {ok:usable===true};
}

async function restoreDirect({page,allowed,healthCheck=directHealth}){
 const before=page.url();
 if(directPage(before)!=='landing'||!allowed())return {ok:false,reason:'not_recoverable'};
 const result=await restore({page,healthCheck:async p=>{
  const health=await healthCheck(p);
  return {ok:health?.ok===true&&allowed()&&p.url()===before};
 }});
 if(!result.navigated||!allowed()||directPage(page.url())!=='inbox')return {ok:false,reason:'return_unconfirmed'};
 return {ok:true};
}
async function readDirect({page,prepare,pending}){
 const drift=()=>{
  const where=directPage(page.url());
  if(where==='inbox')return null;
  return {ready:false,needsRoute:where==='landing',reason:where==='landing'?'messages_route_lost':'unexpected_document'};
 };
 const initial=drift();if(initial)return initial;
 const read=await prepare();
 const after=drift();if(after)return after;
 if(read?.ok!==true||read.readiness?.ready!==true)return {ready:false,reason:read?.reason||read?.state||'not_ready'};
 const last=await pending();
 return drift()||{ready:last?.known===true,pending:last?.pending!==false,reason:last?.known===true?undefined:read.state==='marketplace_absent'?'marketplace_absent':'grid_unconfirmed'};
}
module.exports={outsideInbox,restore,directPage,restoreDirect,readDirect};
