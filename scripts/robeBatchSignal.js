'use strict';
const STATE='__ctRobeBatchSignal';
function begin(browser,account,{clock=Date.now}={}){
 if(!browser[STATE]||browser[STATE].closed)browser[STATE]={account,startedAt:clock(),inboundDuringBatch:false,signaledAt:0,closed:false};
 return browser[STATE];
}
function isInbound(ev,owner,startedAt,now){
 const op=String(ev?.operacao_meta||ev?.operation||'');
 if(!['insertMessage','upsertMessage','processDelta:deltaNewMessage','deltaNewMessage'].includes(op))return false;
 if(!ev.thread_key||!String(ev.message_text||'').trim())return false;
 const sender=String(ev.sender_id||ev.actor_id||''),self=String(owner||ev.account_user_id||'');
 if(sender&&self&&sender===self)return false;
 if(!((sender&&self&&sender!==self)||/^(?:incoming|inbound|received|customer)$/.test(String(ev.direction||'').toLowerCase())))return false;
 let at=Number(ev.server_timestamp_ms||ev.server_timestampMs||ev.message_at||ev.timestamp_ms||0);if(at>0&&at<1e11)at*=1000;
 return Number.isFinite(at)&&at>=startedAt-5000&&at<=now+5000;
}
async function attachOnce({browser,page,account,owner='',clock=Date.now,parseWs,parseHttp,onEvent=()=>{},maxBytes=2*1024*1024}){
 const state=begin(browser,account,{clock});
 if(page.__ctRobeSignalHandle)return page.__ctRobeSignalHandle;
 const cdp=await page.target().createCDPSession(),requests=new Map();let disposed=false;
 const signal=(events,transport)=>{
  if(disposed||state.closed||state.inboundDuringBatch)return;
  if((events||[]).some(ev=>isInbound(ev,owner,state.startedAt,clock()))){state.inboundDuringBatch=true;state.signaledAt=clock();try{onEvent({event:'robe_batch_inbound_signal',nome:account,transport,at:state.signaledAt})}catch{}}
 };
 const onFrame=ev=>{if(disposed||state.inboundDuringBatch)return;const response=ev?.response||{};if(typeof response.payloadData!=='string'||response.payloadData.length>maxBytes)return;try{signal(parseWs(response,owner),'ws')}catch{}};
 const onResponse=ev=>{if(disposed||state.inboundDuringBatch)return;const r=ev?.response||{};if(!/facebook\.com\/(?:api\/graphql|graphql|messaging|ajax\/mercury|ajax\/messaging)/i.test(r.url||''))return;if(r.status<200||r.status>=300)return;if(requests.size>=128)requests.delete(requests.keys().next().value);requests.set(ev.requestId,r.url);};
 const onFinished=async ev=>{const url=requests.get(ev.requestId);requests.delete(ev.requestId);if(!url||disposed||state.inboundDuringBatch||Number(ev.encodedDataLength)>maxBytes)return;try{const res=await cdp.send('Network.getResponseBody',{requestId:ev.requestId});const body=res.base64Encoded?Buffer.from(res.body,'base64').toString('utf8'):res.body;if(typeof body==='string'&&Buffer.byteLength(body)<=maxBytes)signal(parseHttp(body,url,owner),'http')}catch{}};
 const onFailed=ev=>requests.delete(ev.requestId);
 const handle={state,async dispose(){if(disposed)return;disposed=true;requests.clear();for(const [event,fn]of listeners)cdp.off?.(event,fn);page.off?.('close',handle.dispose);browser.off?.('disconnected',handle.dispose);if(page.__ctRobeSignalHandle===handle)delete page.__ctRobeSignalHandle;try{await cdp.detach()}catch{}}};
 const listeners=[['Network.webSocketFrameReceived',onFrame],['Network.responseReceived',onResponse],['Network.loadingFinished',onFinished],['Network.loadingFailed',onFailed]];
 page.__ctRobeSignalHandle=handle;
 try{for(const [event,fn]of listeners)cdp.on(event,fn);page.once?.('close',handle.dispose);browser.once?.('disconnected',handle.dispose);await cdp.send('Network.enable');}
 catch(error){await handle.dispose();throw error;}
 return handle;
}
async function attach(options){
 const page=options.page;if(page.__ctRobeSignalAttaching)return page.__ctRobeSignalAttaching;
 const pending=attachOnce(options);page.__ctRobeSignalAttaching=pending;
 try{return await pending}finally{if(page.__ctRobeSignalAttaching===pending)delete page.__ctRobeSignalAttaching}
}
function pending(browser){return browser?.[STATE]?.inboundDuringBatch===true;}
module.exports={begin,attach,pending,isInbound,STATE};
