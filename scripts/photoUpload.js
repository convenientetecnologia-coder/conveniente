'use strict';
const {isPhotoUploadUrl}=require('./mobilePublishProxy');

function photoConfirmation(status, text) {
  if (status < 200 || status >= 300) return {ok:false,reason:'photo_http_'+status};
  let data;
  try { data=JSON.parse(String(text).replace(/^for\s*\(;;\);?\s*/,'')); }
  catch { return {ok:false,reason:'photo_invalid_response'}; }
  let photoId=null,rejected=false,visited=0;
  function visit(node,parent='',depth=0) {
    if (!node || typeof node!=='object' || depth>18 || ++visited>15000) return;
    if (node.error || (Array.isArray(node.errors)&&node.errors.length)) rejected=true;
    for (const [key,value] of Object.entries(node)) {
      if ((/^(photo_?id|fbid)$/i.test(key) || (key==='id'&&/photo/i.test(parent))) && /^\d+$/.test(String(value))) photoId=String(value);
      visit(value,key,depth+1);
    }
  }
  visit(data);
  if (rejected) return {ok:false,reason:'photo_server_rejected'};
  return photoId ? {ok:true,photoId,status} : {ok:false,reason:'photo_id_unconfirmed'};
}

// Passive observation: native file input uploads the file. Never replay a POST,
// reload the page, or treat HTTP 200 / a local thumbnail as server confirmation.
function watchPhotoUpload(page,{timeoutMs=300000,healthGraceMs=30000,healthPollMs=500,failureGraceMs=5000}={}) {
  const start=Date.now();
  const lease=require('./interactionLease'),budget=require('./interactionBudget');
  lease.assert(page);
  const allowed=budget.timeout(page,timeoutMs,start);
  if(allowed<=0)throw Error('photo_upload_budget_exhausted');
  const abort=new AbortController(),grace=Math.min(30000,Math.max(0,healthGraceMs)),poll=Math.min(1000,Math.max(10,healthPollMs));
  let settled=false,validating=false,timer,healthTimer,failureTimer,unhealthySince=null,serverConfirmation=null;
  let requestsSeen=0,responsesSeen=0,failedRequests=0;
  let resolve;
  const result=new Promise(done=>{resolve=done;});
  function finish(value) {
    if(settled)return;
    settled=true;clearTimeout(timer);clearTimeout(failureTimer);clearInterval(healthTimer);abort.abort();
    page.off('response',response);page.off('close',closed);page.off('request',request);page.off('requestfailed',failed);
    resolve({...value,waitedMs:Date.now()-start,requestsSeen,responsesSeen,failedRequests});
  }
  const closed=()=>finish({ok:false,reason:'photo_page_closed'});
  const isUpload=req=>req.method()==='POST'&&isPhotoUploadUrl(req.url());
  function request(req){if(!settled&&isUpload(req)){requestsSeen++;clearTimeout(failureTimer);}}
  function failed(req){
    if(settled||!isUpload(req))return;
    failedRequests++;clearTimeout(failureTimer);
    // Give a browser-owned retry time to arrive; this observer never replays it.
    failureTimer=setTimeout(()=>finish({ok:false,reason:'photo_network_failed'}),Math.min(5000,Math.max(0,failureGraceMs)));
  }
  async function response(res) {
    try {
      if(settled||validating||res.request().method()!=='POST'||!isPhotoUploadUrl(res.url()))return;
      responsesSeen++;clearTimeout(failureTimer);
      const confirmation=photoConfirmation(res.status(),await res.text());
      if(settled)return;
      if(!confirmation.ok){finish(confirmation);return;}
      serverConfirmation=confirmation;
      validating=true;
      const handle=await page.waitForFunction(()=>{
        const loaded=img=>img.complete&&img.naturalWidth>0;
        if(Array.from(document.images).some(img=>loaded(img)&&String(img.src||'').startsWith('blob:')))return true;
        return Array.from(document.querySelectorAll('[aria-label]')).some(el=>{
          if(!/remover foto|remove photo/i.test(el.getAttribute('aria-label')||''))return false;
          if(el.isConnected===false||el.getAttribute('aria-disabled')==='true')return false;
          for(let p=el,i=0;p&&i<8;i++,p=p.parentElement){
            if(Array.from(p.querySelectorAll('img')).some(loaded))return true;
            // Native attachment state is authoritative after the upload endpoint
            // returned a photo ID; a CSS thumbnail need not contain an img.
            const text=String(p.innerText||p.textContent||'').replace(/\s+/g,' ');
            if(/(?:^|\D)[1-9]\d*\s+(?:fotos?\s+anexad[ao]s?|photos?\s+attached)\b/i.test(text))return true;
          }
          return false;
        });
      },{timeout:Math.max(1,allowed-(Date.now()-start)),signal:abort.signal});
      await handle.dispose?.();
      lease.assert(page);
      finish({...confirmation,preview:true});
    } catch (error) {
      if(error?.code==='interaction_without_healthy_proxy_turn'){
        finish({ok:false,reason:'photo_proxy_unhealthy',proxyUnavailable:true});return;
      }
      if(validating)finish({ok:false,reason:'photo_preview_unconfirmed',serverConfirmed:!!serverConfirmation?.ok,
        photoId:serverConfirmation?.photoId||null,error:String(error?.message||error).slice(0,180)});
      // A failed response body can precede the browser's own upload retry.
    }
  }
  page.on('response',response);page.once('close',closed);page.on('request',request);page.on('requestfailed',failed);
  timer=setTimeout(()=>finish({ok:false,reason:allowed<timeoutMs?'photo_upload_budget_exhausted':'photo_upload_timeout'}),allowed);
  healthTimer=setInterval(()=>{
    if(settled)return;
    try{lease.assert(page);unhealthySince=null;}
    catch(error){
      if(error?.code!=='interaction_without_healthy_proxy_turn')return;
      if(unhealthySince===null)unhealthySince=Date.now();
      const state=page.browser?.()?.__ctIsolatedFlow?.rail?.operationSnapshot?.();
      if(state?.closed||budget.timeout(page,1)<=0||Date.now()-unhealthySince>=grace)
        finish({ok:false,reason:'photo_proxy_unhealthy',proxyUnavailable:true});
    }
  },poll);
  return {wait:()=>result,cancel:()=>finish({ok:false,reason:'photo_upload_canceled'})};
}
module.exports={photoConfirmation,watchPhotoUpload};
