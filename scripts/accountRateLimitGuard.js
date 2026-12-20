'use strict';
const rate=require('./robeRateLimit');
const installed=new WeakMap(),pending=new WeakMap();
const accountHolds=new Map();
function remember(account,until,now=Date.now()){
 for(const [key,end]of accountHolds)if(end<=now)accountHolds.delete(key);
 if(account)accountHolds.set(String(account),until);
}
function forAccount(account,manifest,now=Date.now()){
 const key=String(account||''),held=accountHolds.get(key)||0;
 if(held<=now)accountHolds.delete(key);
 return Math.max(held>now?held:0,rate.until(manifest,now));
}
function active(browser,now=Date.now()){const q=browser?.__ctAccountQuarantine;return q?.until>now?q.until:0;}
function error(until){return Object.assign(Error('account_rate_limited'),{code:'account_rate_limited',ROBE_RATE_LIMITED:true,until});}
function assert(page){const until=active(page?.browser?.());if(until)throw error(until);}
function mark(browser,until){
 browser.__ctAccountQuarantine={until,reason:'rate_limited'};
 browser.__ctVirtusNavigation?.cancel?.('account_rate_limited');
 browser.__ctVirtusCadenceController?.abort?.(error(until));
}
function hydrate(browser,manifest){
 if(!browser.__ctVirtusCadenceController)browser.__ctVirtusCadenceController=new AbortController();
 const until=rate.until(manifest);if(until)mark(browser,until);return until;
}
async function trip(page,account,{source='page_warning',now=Date.now(),random=Math.random,store,onEvent=()=>{},close}={}){
 const browser=page?.browser?.();if(!browser)throw Error('rate_limit_browser_missing');
 if(pending.has(browser)&&active(browser,now))return pending.get(browser);
 const durationMs=rate.duration(random),until=active(browser,now)||now+durationMs;
 remember(account,until,now);
 page.__ctRobeRateLimited=true;
 mark(browser,until);browser.__ctPlannedLifecycleClose='rate_limited_quarantine';
 try{Promise.resolve(page._client?.()?.send('Page.stopLoading')).catch(()=>{});}catch{}
 const closing=close||((b)=>typeof b.close==='function'?require('./accountBrowserHost').closeAndWait(b):Promise.resolve());
 const task=(async()=>{
  const results=await Promise.allSettled([
   rate.pause(account,{now,source,durationMs,store,onEvent}),
   Promise.resolve().then(()=>closing(browser))
  ]);
  if(results[0].status==='rejected')throw results[0].reason;
  const event=results[0].value;mark(browser,event.until);remember(account,event.until,now);
  if(results[1].status==='rejected'){
   try{onEvent({step:'account_quarantine_close_unconfirmed',reason:String(results[1].reason?.code||results[1].reason?.message||'close_failed')});}catch{}
   throw results[1].reason;
  }
  return event;
 })();pending.set(browser,task);return task;
}
// Runs in a document. Customer messages/listing text cannot report a block.
function observeDocument(){
 if(window!==window.top)return;
 if(window.__ctRateLimitObserver)return;
 window.__ctRateLimitObserver=true;let timer=null,reported=false;
 const blocked=value=>/\bvoce esta (?:temporariamente bloquead[oa]|bloquead[oa] temporariamente)\b|\byou(?:(?:'|’)re| are) temporarily blocked\b/.test(String(value||'').normalize('NFD').replace(/\p{M}/gu,'').toLowerCase());
 const visible=el=>{
  const r=el.getBoundingClientRect();if(r.width<=1||r.height<=1||el.closest('[aria-hidden="true"],[inert]'))return false;
  for(let node=el;node;node=node.parentElement){const s=getComputedStyle(node);if(s.display==='none'||s.visibility==='hidden'||s.visibility==='collapse'||Number(s.opacity)===0)return false;}
  return true;
 };
 function inspect(){
  timer=null;if(reported||!document.body)return;
  const nodes=[...document.querySelectorAll('h1,h2,[role="heading"],[role="dialog"],[aria-modal="true"],[role="alert"]')];
  const excluded='[role="grid"],[role="feed"],[role="row"],article,[data-pagelet*="Chat"]';
  const text=el=>{
   const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT,{
    acceptNode:node=>node.parentElement?.closest(excluded)?NodeFilter.FILTER_REJECT:NodeFilter.FILTER_ACCEPT
   });
   const parts=[];while(walker.nextNode())if(visible(walker.currentNode.parentElement))parts.push(walker.currentNode.textContent);
   return parts.join(' ');
  };
  const found=nodes.some(el=>!el.closest(excluded)&&blocked(el.textContent)&&visible(el)&&blocked(text(el)));
  if(!found)return;reported=true;
  Promise.resolve(window.__ctReportTemporaryBlock?.()).catch(()=>{});
 }
 const kick=()=>{if(!timer&&!reported)timer=setTimeout(inspect,50);};
 const start=()=>{inspect();const observer=new MutationObserver(kick);observer.observe(document.documentElement,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:['style','class','aria-hidden','role']});};
 if(document.documentElement)start();else document.addEventListener('DOMContentLoaded',start,{once:true});
}
async function install(page,account,{onEvent=()=>{},...options}={}){
 if(installed.has(page))return installed.get(page);
 const job=(async()=>{
  await page.exposeFunction('__ctReportTemporaryBlock',async()=>{
   try{return await trip(page,account,{...options,source:'document_warning',onEvent});}
   catch(e){try{onEvent({step:'account_quarantine_failed',reason:String(e.code||e.message)});}catch{}return {ok:false};}
  });
  await page.evaluateOnNewDocument(observeDocument);
  await page.evaluate(observeDocument);
 })();installed.set(page,job);try{await job;}catch(e){installed.delete(page);throw e;}return job;
}
module.exports={active,forAccount,assert,error,hydrate,trip,install,observeDocument};
