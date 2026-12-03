'use strict';
// Passive metadata only: never persist request bodies, query variables or URLs with query strings.
function describe(request){
 try{
  const url=new URL(request.url());
  if(!/(^|\.)facebook\.com$|(^|\.)messenger\.com$/.test(url.hostname)||!/\/api\/graphql|\/ajax\/mercury|\/messaging|\/graphql/.test(url.pathname))return null;
  let name='';const raw=request.postData?.();
  if(raw){try{const data=JSON.parse(raw);name=data.fb_api_req_friendly_name||data.operationName||''}catch{const data=new URLSearchParams(raw);name=data.get('fb_api_req_friendly_name')||data.get('operationName')||''}}
  return {path:url.pathname,method:request.method?.()||'',name:String(name).replace(/[^\w.-]/g,'').slice(0,120),resourceType:request.resourceType?.()||''};
 }catch{return null}
}
function observe(page,{clock=Date.now}={}){
 const pending=page.__ctVirtusPendingInbox||(page.__ctVirtusPendingInbox=new Set()),rows=new Map();
 page.on('request',request=>{const item=describe(request);if(item){pending.add(request);rows.set(request,{...item,at:clock(),responseAt:null,status:null,contentType:null})}});
 const finish=request=>{pending.delete(request);rows.delete(request)};
 page.on('requestfinished',finish);page.on('requestfailed',finish);
 page.on('response',response=>{const row=rows.get(response.request());if(row){row.responseAt=clock();row.status=response.status();row.contentType=String(response.headers?.()['content-type']||'').slice(0,100)}});
 return ()=>[...rows.values()].slice(0,12).map(row=>({...row,ageMs:Math.max(0,clock()-row.at)}));
}
module.exports={describe,observe};
