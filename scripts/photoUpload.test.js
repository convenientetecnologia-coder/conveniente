'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const {photoConfirmation,watchPhotoUpload}=require('./photoUpload');
test('HTTP200 e miniatura local não provam upload sem photoID confirmado pelo servidor',()=>{
  for(const body of ['<html>erro</html>','{}','{"payload":{}}','{"error":1357054,"payload":{"photoID":"123"}}','{"errors":[{}]}'])assert.equal(photoConfirmation(200,body).ok,false);
  assert.equal(photoConfirmation(503,'{"payload":{"photoID":"123"}}').ok,false);
  assert.deepEqual(photoConfirmation(200,'for (;;);{"payload":{"photoID":"123456789"}}'),{ok:true,photoId:'123456789',status:200});
});
test('somente POST de upload com resposta válida e prévia pronta permite avançar',async()=>{
  const page=new EventEmitter();let previewReady,waits=0;
  page.waitForFunction=async()=>{waits++;await new Promise(done=>{previewReady=done;});return {dispose:async()=>{}};};
  const watch=watchPhotoUpload(page,{timeoutMs:2000});
  const response=method=>({request:()=>({method:()=>method}),url:()=> 'https://upload.facebook.com/ajax/react_composer/attachments/photo/upload',status:()=>200,text:async()=>'{"payload":{"photoID":"123456789"}}'});
  page.emit('response',response('OPTIONS'));await new Promise(setImmediate);assert.equal(waits,0);
  let finished=false;const result=watch.wait().then(value=>{finished=true;return value;});
  page.emit('response',response('POST'));await new Promise(setImmediate);
  assert.equal(waits,1);assert.equal(finished,false);
  previewReady();assert.equal((await result).ok,true);assert.equal(page.listenerCount('response'),0);
});
test('timeout, fechamento e cancelamento não geram falso positivo nem deixam listeners',async()=>{
  for(const mode of ['timeout','close','cancel']){
    const page=new EventEmitter(),watch=watchPhotoUpload(page,{timeoutMs:20});
    if(mode==='close')page.emit('close');
    if(mode==='cancel')watch.cancel();
    const result=await watch.wait();assert.equal(result.ok,false);assert.equal(page.listenerCount('response'),0);assert.equal(page.listenerCount('close'),0);
  }
});

test('prévia remota no sexto nível do cartão é reconhecida após photoID confirmado',async()=>{
 const page=new EventEmitter(),image={complete:true,naturalWidth:482,src:'https://cdn.example/photo.jpg'};
 const nodes=Array.from({length:6},(_,i)=>({getAttribute:()=>i===0?'Remover foto 1 de 1':'',querySelectorAll:()=>i===5?[image]:[]}));
 nodes.forEach((n,i)=>n.parentElement=nodes[i+1]||null);
 page.waitForFunction=async fn=>{const previous=global.document;try{global.document={images:[image],querySelectorAll:()=>[nodes[0]]};assert.equal(fn(),true);return {dispose:async()=>{}}}finally{global.document=previous}};
 const watch=watchPhotoUpload(page,{timeoutMs:1000});
 page.emit('response',{request:()=>({method:()=>'POST'}),url:()=>'https://upload.facebook.com/ajax/react_composer/attachments/photo/upload',status:()=>200,text:async()=>'{"payload":{"photoID":"123456789"}}'});
 assert.equal((await watch.wait()).preview,true);
});

test('upload stops at the existing authority deadline instead of occupying a chair for five minutes',async()=>{
 const page=new EventEmitter();page.browser=()=>({__ctIsolatedFlow:{deadlineAt:Date.now()+45}});
 const started=Date.now(),watch=watchPhotoUpload(page,{timeoutMs:600});
 const result=await watch.wait();assert.equal(result.reason,'photo_upload_budget_exhausted');
 assert.ok(Date.now()-started<350);assert.equal(page.listenerCount('response'),0);
});
test('lost proxy health stops observation and clears its listeners without declaring a photo uploaded',async()=>{
 let healthy=true;const page=new EventEmitter();
 page.browser=()=>({__ctIsolatedFlow:{proxyRequired:true,rail:{isProxyArmed:true,operationSnapshot:()=>({healthy})}}});
 const watch=watchPhotoUpload(page,{timeoutMs:600,healthGraceMs:30,healthPollMs:10});healthy=false;
 const result=await watch.wait();assert.equal(result.ok,false);assert.equal(result.reason,'photo_proxy_unhealthy');
 for(const event of ['response','close','request','requestfailed'])assert.equal(page.listenerCount(event),0);
});
test('a failed native photo request is diagnosed explicitly and is not replayed',async()=>{
 const page=new EventEmitter(),watch=watchPhotoUpload(page,{timeoutMs:300,failureGraceMs:10});
 const request={method:()=>'POST',url:()=>'https://upload.facebook.com/ajax/react_composer/attachments/photo/upload'};
 page.emit('request',request);page.emit('requestfailed',request);
 const result=await watch.wait();assert.equal(result.reason,'photo_network_failed');assert.equal(result.requestsSeen,1);
 assert.equal(result.failedRequests,1);assert.equal(result.ok,false);
});
test('brief proxy health changes recover inside the existing turn without a false upload error',async()=>{
 let healthy=true;const page=new EventEmitter();
 page.browser=()=>({__ctIsolatedFlow:{proxyRequired:true,rail:{isProxyArmed:true,operationSnapshot:()=>({healthy})}}});
 page.waitForFunction=async()=>({dispose:async()=>{}});
 const watch=watchPhotoUpload(page,{timeoutMs:400,healthGraceMs:60,healthPollMs:10});healthy=false;
 setTimeout(()=>{healthy=true},20);
 setTimeout(()=>page.emit('response',{request:()=>({method:()=>'POST'}),url:()=>'https://upload.facebook.com/ajax/photo/upload',status:()=>200,text:async()=>'{"payload":{"photoID":"123456789"}}'}),40);
 assert.equal((await watch.wait()).ok,true);assert.equal(page.listenerCount('request'),0);
});
test('a browser-owned upload retry can recover during the failure grace without an implicit replay',async()=>{
 const page=new EventEmitter();page.waitForFunction=async()=>({dispose:async()=>{}});
 const watch=watchPhotoUpload(page,{timeoutMs:300,failureGraceMs:70});
 const req={method:()=>'POST',url:()=>'https://upload.facebook.com/ajax/photo/upload'};
 page.emit('request',req);page.emit('requestfailed',req);
 setTimeout(()=>{page.emit('request',req);page.emit('response',{request:()=>req,url:req.url,status:()=>200,text:async()=>'{"payload":{"photoID":"123456789"}}'})},20);
 const result=await watch.wait();assert.equal(result.ok,true);assert.equal(result.requestsSeen,2);assert.equal(result.failedRequests,1);
});
test('canceling preview observation aborts the actual browser wait and removes every observer',async()=>{
 const page=new EventEmitter();let aborted=false;
 page.waitForFunction=async(_fn,options)=>new Promise((_resolve,reject)=>options.signal.addEventListener('abort',()=>{aborted=true;reject(Error('aborted'))},{once:true}));
 const watch=watchPhotoUpload(page,{timeoutMs:1000});
 page.emit('response',{request:()=>({method:()=>'POST'}),url:()=>'https://upload.facebook.com/ajax/photo/upload',status:()=>200,text:async()=>'{"payload":{"photoID":"123456789"}}'});
 await new Promise(setImmediate);watch.cancel();assert.equal((await watch.wait()).ok,false);
 assert.equal(aborted,true);for(const event of ['response','close','request','requestfailed'])assert.equal(page.listenerCount(event),0);
});

test('server-confirmed native attachment counts even when Chrome paints its thumbnail without an img element',async()=>{
 const page=new EventEmitter(),card={innerText:'Fotos 1/10 1 foto anexada',querySelectorAll:()=>[]};
 const remove={isConnected:true,getAttribute:k=>k==='aria-label'?'Remover foto 1 de 1':null,querySelectorAll:()=>[],parentElement:card};
 page.waitForFunction=async fn=>{const previous=global.document;try{global.document={images:[],querySelectorAll:()=>[remove]};assert.equal(fn(),true);return {dispose:async()=>{}};}finally{global.document=previous}};
 const watch=watchPhotoUpload(page,{timeoutMs:100});
 page.emit('response',{request:()=>({method:()=>'POST'}),url:()=>'https://upload.facebook.com/ajax/photo/upload',status:()=>200,text:async()=>'{"payload":{"photoID":"123456789"}}'});
 const r=await watch.wait();assert.equal(r.ok,true);assert.equal(r.photoId,'123456789');assert.equal(r.preview,true);
});
