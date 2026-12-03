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
 let completedMessagingAt=0,completedMessagingResponseAt=0;
 const messaging=row=>/\/ajax\/mercury|\/messaging/.test(row.path)||/^(?:MW|MAW|LSPlatform)|inbox|messenger|messages|thread|conversation|lightspeed/i.test(row.name);
 page.on('request',request=>{const item=describe(request);if(item){pending.add(request);rows.set(request,{...item,at:clock(),responseAt:null,status:null,contentType:null})}});
 const finish=(request,success)=>{const row=rows.get(request);if(success&&row&&messaging(row)&&row.status>=200&&row.status<400&&!row.cached&&row.responseAt>=completedMessagingResponseAt){completedMessagingAt=clock();completedMessagingResponseAt=row.responseAt}pending.delete(request);rows.delete(request)};
 page.on('requestfinished',r=>finish(r,true));page.on('requestfailed',r=>finish(r,false));
 page.on('response',response=>{const row=rows.get(response.request());if(row){row.responseAt=clock();row.status=response.status();row.cached=!!(response.fromCache?.()||response.fromServiceWorker?.());row.contentType=String(response.headers?.()['content-type']||'').slice(0,100)}});
 const describePending=()=>[...rows.values()].slice(0,12).map(row=>({...row,ageMs:Math.max(0,clock()-row.at)}));
 const snapshot=()=>describePending();
 snapshot.network=connectedAt=>{
  const freshCompleted=completedMessagingAt>=connectedAt&&completedMessagingResponseAt>=connectedAt&&completedMessagingAt>0,ignored=[];let blocking=0;
  for(const row of rows.values()){
   const acknowledged=row.responseAt!==null&&row.status>=200&&row.status<400&&!row.cached;
   let reason=null;
   // These operations do not load conversation rows. A telemetry/promotion
   // request left pending by a previous offline period must not impose
   // network-idle on an otherwise complete inbox. Readiness still requires
   // a stable DOM and fresh network evidence in virtusInboxReady.
   if(auxiliary(row.name))reason='auxiliary_non_inbox_query';
   // No network-idle requirement: a finished current inbox response plus the
   // caller's stable complete DOM permits an older acknowledged request, a
   // known background query or a persistent multipart messaging stream.
   // Unknown finite/in-flight queries and requests without headers still block.
   else if(freshCompleted&&row.at<connectedAt&&row.responseAt===null)reason='previous_connection_request';
   else if(freshCompleted&&acknowledged){
    if(row.responseAt<connectedAt)reason='previous_connection_response';
    else if(!messaging(row)&&/presence|notification|badge|heartbeat|typing|clientevent/i.test(row.name))reason='background_query';
    else if(messaging(row)&&/multipart\/mixed|text\/event-stream/i.test(row.contentType||''))reason='messaging_stream';
   }
   if(reason)ignored.push({name:row.name,path:row.path,reason});else blocking++;
  }
  return {pending:blocking,rawPending:rows.size,completedMessagingAt,pendingRequests:describePending(),ignoredRequests:ignored.slice(0,12)};
 };
 return snapshot;
}
function auxiliary(name){return /^FBScreenTimeLogger_syncMutation$|^(?:MW|MAW).*QuickPromotion.*Query$|^usePseudoBlockedUserInterstitialF\d*Query$/.test(String(name||''))}
module.exports={describe,observe,auxiliary};
