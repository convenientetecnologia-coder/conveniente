'use strict';
// Read the existing seller list, regardless of card ID, title or link model.
function inspect(){
 const visible=e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>2&&r.height>2&&s.display!=='none'&&s.visibility!=='hidden'};
 if(!/\/marketplace\/you\/selling/.test(location.pathname))return {ready:false,reason:'not_selling'};
 const main=document.querySelector('[role="main"]')||document.body,text=String(main?.innerText||'');
 if(/voce esta offline|you.re offline|err_internet|pagina nao esta disponivel/i.test(text))return {ready:false,reason:'selling_offline'};
 if(document.readyState==='loading'||[...main.querySelectorAll('[role="progressbar"],[aria-busy="true"]')].some(visible))return {ready:false,reason:'selling_loading'};
 const labels=[...text.matchAll(/(?:anunciado\s+em|listed\s+on)\s+\d{1,2}[\/.-]\d{1,2}(?:[\/.-]\d{2,4})?|anunciado\s+(?:hoje|ontem|agora)|listed\s+(?:today|yesterday|just now)|(?:ha|há)\s+(?:\d+|um|uma)\s+(?:minutos?|horas?)|(?:\d+\s+(?:minutes?|hours?)|an? hour|a minute)\s+ago/gi)].map(x=>x[0]);
 const own=/marcar como indispon[ií]vel|marcar como vendido|turbinar classificado|boost listing|mark as (?:sold|unavailable)/i.test(text);
 return {ready:own&&labels.length>0,reason:own&&labels.length?'loaded':'selling_cards_loading',labels};
}
async function wait(page,{matchesDate,assertHealthy=async()=>{},now=Date.now,sleep=ms=>new Promise(r=>setTimeout(r,ms)),maxMs=120000,read=()=>page.evaluate(inspect)}={}){
 const end=now()+maxMs;let since=null,last;
 while(now()<end){
  await assertHealthy();last=await read();
  if(last?.ready&&(!matchesDate||last.labels?.some(matchesDate))){if(since===null)since=now();if(now()-since>=2000)return {...last,ready:true};}
  else since=null;
  await sleep(1000);
 }
 return {ready:false,reason:last?.ready?'selling_date_not_loaded':last?.reason||'selling_read_timeout'};
}
module.exports={inspect,wait};
