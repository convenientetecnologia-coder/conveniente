'use strict';
const {VirtusTurn}=require('./virtusTurn');
const {Activity}=require('./virtusActivity');
async function create({nome,onState=()=>{},dependencies={},workOnly=false}){
 const config=dependencies.config||require('./serverConfig').readServerConfigEffective();
 const pilot=dependencies.pilot===undefined?readPilot():dependencies.pilot;
 const accountPilot=pilot?.enabled===true&&pilot.accountId===nome;
 if(config.virtus?.proxyEnabled!==true&&!accountPilot&&!workOnly)return null;
 if(config.virtus?.proxyEnabled!==true&&!dependencies.allowPilot&&!accountPilot&&!workOnly&&process.env.VIRTUS_PROXY_PILOT_ACCOUNT!==nome)throw Error('virtus_proxy_pilot_not_enabled_for_account');
 if(!dependencies.allowPilot){const fs=require('node:fs'),path=require('node:path');let desired={};try{desired=JSON.parse(fs.readFileSync(path.join(__dirname,'../dados/desired.json'),'utf8'))}catch{}const engine=String(desired._autoMode?.engine||desired.autoMode?.engine||desired.engine||'delta').toLowerCase();if(engine==='legacy')throw Error('virtus_proxy_requires_delta_engine');}
 const cp2=dependencies.cp2||require('./carrierV2/accountOperation');
 await cp2.ensureConfig();
 const Client=dependencies.Client||require('./carrierV2/client').OperationClient;
 const available=await new Client(cp2.readConfig()).capabilities();let rotationPolicy=available.rotation||null;
 if(available.virtusTurns!==true)throw Error('virtus_proxy_transport_not_ready');
 const rails=dependencies.rails||require('./robeRail');
 const rail=rails.createDirectSwitch({requireProxy:true});let port;
 try{
  port=await rail.listen();
  const clock=dependencies.clock||Date.now,replyWaitMs=dependencies.replyWaitMs??180000;
  const cadence=new(require('./virtusVisitCadence').VisitCadence)({clock,random:dependencies.random});
  const turn=new VirtusTurn({rail,onState,onTrace:async trace=>{
   if(trace.endedAt&&trace.acquiredAt)cadence.released({engaged:activity.snapshot().engaged,policy:trace.outcome==='action_completed'?rotationPolicy:null,override:dependencies.revisitMs});
   if(!bootstrapOutcome&&startupFinished&&trace.intent==='warm'&&trace.endedAt){bootstrapOutcome={at:trace.endedAt,ok:trace.checkConfirmed===true,reason:trace.reason||trace.outcome};onState(api.snapshot())}
   await (dependencies.onTrace||(value=>require('./virtusTurnEvidence').record(nome,value)))(trace);
  },beforeDisconnect:async()=>{if(browser)for(const page of await browser.pages())try{await page.setOfflineMode(true)}catch{}},acquire:({intent,signal,readOnly})=>cp2.begin({nome,purpose:'virtus',intent,urgent:readOnly===true,messageIsolation:true,observationRecovery:(readOnly||['warm','observe','engaged'].includes(intent))&&!!deliveryLedger.accountBlocked?.(nome),hotUntil:Math.floor(activity.snapshot().hotUntil/1000),signal,isReady:dependencies.isReady||(()=>accountStillWanted(nome))}),prove:async()=>{
   // Virtus needs a TLS exit-IP proof, not the posting provider's ASN lookup.
   // Use the same lightweight source already checked by phone health.
   const raw=await rails.proveThroughRail(port,{target:'ipify'});let payload;try{payload=JSON.parse(raw)}catch{throw Error('virtus_proxy_invalid_proof')}
   const proof=rails.readExit(payload);if(!proof.ip)throw Error('virtus_proxy_missing_ip');return proof;
  }});
  let bootResolve,bootReady,bootReject;
  const bootGate=new Promise(resolve=>bootResolve=resolve);
  const ready=new Promise((resolve,reject)=>{bootReady=resolve;bootReject=reject});
  const boot=()=>{const task=turn.run('warm',async()=>{bootReady();await bootGate;return lastInbox||{ok:false,state:'incomplete',reason:'startup_inbox_unconfirmed'}});task.catch(bootReject);return ready};
  let bootstrapOutcome=null,runtimeStartupPending=null,bootFinishRequested=false,postPublishResume=null,borrowedStartup=false;
  let browser=null,timer=null,stopped=false,lastNetworkAt=0,lastSyncNetworkAt=0,connectedAt=Date.now(),observerBusy=false,observerOptions=null,observerLastTickAt=0,lastObserveAttemptAt=0,observerSkipReason=null,observerVersion=0,startupFinished=false,healthCheck=null,lastInbox=null,activeLease=null,expectedSend=null,outgoingEvidence=null,humanHeld=false,humanControl=null;
  const deliveryLedger=dependencies.deliveryLedger||require("./virtusDeliveryLedger");
  let closedBrowserTimer=null,recoveringClosedBrowser=false,nextTransportRecoveryAt=0,transportRecoveryDelay=2000;
  let lastDocumentNavigation=null,documentNavigations=0,plannedNavigationReason=null,lastBootGate=null;
  const activity=new Activity({clock,replyWaitMs});const inboundByThread=new Map();let lastReplyTiming=null;const burst=[];let visitIntent=null,visitReplied=false,acceptsBurst=false;
  const deferredTurn=(intent,options)=>{
   const pinRetryAt=lastInbox?.state==='blocked'&&lastInbox.health==='pin'?lastInbox.at+300000:0;
   if(intent!=='human'&&pinRetryAt>clock())return {ok:false,deferred:true,state:'blocked',health:'pin',reason:'pin_retry_cooldown',error:'delta_runtime_not_ready',retryAt:pinRetryAt};
   const next=cadence.snapshot();
   const fullInterval=options?.cadenced==='observer';
   if(options?.cadenced&&(fullInterval?next.remainingMs:next.backgroundRemainingMs)>0)return {ok:false,deferred:true,reason:'virtus_revisit_interval',retryAt:fullInterval?next.nextVisitAt:next.nextBackgroundReadAt};
   return null;
  };
 const api={turn,proxyServer:'127.0.0.1:'+port,boot,
   async openAccountWork(acquire){
    turn.cancelWaitingObservation();
    return require('./accountWorkScope').open(action=>api.run('human',action,{readOnly:true,acquire:async options=>{
      const lease=await acquire(options);return Object.assign(Object.create(lease),{close:async()=>{}});
    }}));
   },
   async visitWithinAccountWork(){
    if(!activeLease||activeLease.snapshot().healthy!==true)throw Error('account_work_visit_without_turn');
    const previous=activeLease,previousIntent=visitIntent;
    activeLease=Object.assign(Object.create(previous),{possibleSideEffect:()=>previous.possibleSideEffect('virtus'),confirm:()=>previous.confirm('virtus')});
    visitIntent='warm';
    try{
      if(observerOptions)return await api.performVisit(observerOptions);
      if(postPublishResume){const resume=postPublishResume;postPublishResume=null;lastInbox=null;borrowedStartup=true;acceptsBurst=true;try{await resume();if(lastInbox?.ok===true)await api.waitForReplies();return lastInbox||{ok:false,reason:'shared_inbox_unconfirmed'}}finally{borrowedStartup=false;acceptsBurst=false}}
      return {ok:true,skipped:true,reason:'virtus_not_available'};
    }finally{activeLease=previous;visitIntent=previousIntent;}
   },
   attach(value){
    browser=value;browser.__ctVirtusProxy=api;
    closedBrowserTimer=(dependencies.setClosedBrowserInterval||setInterval)(async()=>{
      if(!turn.closed||stopped||humanHeld||recoveringClosedBrowser||Date.now()<nextTransportRecoveryAt||!browser?.isConnected?.())return;
      recoveringClosedBrowser=true;
      try{
       const recovered=await turn.reconcileTransport();
       if(recovered)lastInbox={ok:false,state:'incomplete',reason:'transport_reconciled_requires_inbox_check'};
       transportRecoveryDelay=recovered?2000:Math.min(30000,transportRecoveryDelay*2);
       nextTransportRecoveryAt=Date.now()+transportRecoveryDelay;
       onState({...api.snapshot(),transportRecovery:recovered?'reconciled':'waiting_authoritative_closure'});
      }catch(error){transportRecoveryDelay=Math.min(30000,transportRecoveryDelay*2);nextTransportRecoveryAt=Date.now()+transportRecoveryDelay;onState({...api.snapshot(),error:'virtus_transport_reconciliation:'+String(error.message||error)})}
      finally{recoveringClosedBrowser=false}
    },2000);closedBrowserTimer.unref?.();
    const watch=page=>{
     if(page.__ctVirtusProxyObserved)return;page.__ctVirtusProxyObserved=true;
     page.__ctVirtusInboxNetwork=require('./virtusInboxNetwork').observe(page);
     const relevant=request=>{try{const u=new URL(request.url());return /(^|\.)facebook\.com$|(^|\.)messenger\.com$/.test(u.hostname)&&/\/api\/graphql|\/ajax\/mercury|\/messaging|\/graphql/.test(u.pathname)}catch{return false}};
     page.on('request',request=>{
      try{if(request.isNavigationRequest()&&request.frame()===page.mainFrame()){
        lastDocumentNavigation={at:Date.now(),path:new URL(request.url()).pathname,reason:plannedNavigationReason||'browser_document_navigation'};
        documentNavigations++;onState(api.snapshot());
      }}catch{}
     });
     page.on('response',res=>{try{const u=new URL(res.url());if(/(^|\.)facebook\.com$|(^|\.)messenger\.com$/.test(u.hostname)&&res.status()>=200&&res.status()<400&&!res.fromCache()&&!res.fromServiceWorker()){api.noteNetwork();if(relevant(res.request()))api.noteSyncNetwork()}}catch{}});
    };
    browser.pages().then(pages=>pages.forEach(watch)).catch(()=>{});
    browser.on('targetcreated',target=>target.page().then(page=>{if(page)watch(page)}).catch(()=>{}));
    browser.once('disconnected',()=>{api.close().catch(()=>{})});
   },
   finishBoot(){bootFinishRequested=true;if(!runtimeStartupPending){startupFinished=true;bootResolve()}},
   async withRuntimeStartup(action){
    // First startup is already covered by boot(). A restarted runtime must
    // obtain a fresh turn before any navigation or inbox preparation.
    if(runtimeStartupPending)return runtimeStartupPending;
    // Post-publication startup is already inside the same account's proved
    // borrowed chair. A second warm admission here would wait on itself.
    if(borrowedStartup&&activeLease?.snapshot().healthy===true&&turn.state==='online'){
      runtimeStartupPending=Promise.resolve().then(action).finally(()=>{runtimeStartupPending=null});
      return runtimeStartupPending;
    }
    if(!startupFinished&&turn.state==='online'){
      // The runtime requests finishBoot before its final asynchronous setup.
      // Retain the original chair until the entire initializer has settled.
      runtimeStartupPending=Promise.resolve().then(action).catch(error=>{
        api.noteInbox({ok:false,state:'incomplete',reason:String(error.message||error)});bootFinishRequested=true;throw error;
      }).finally(()=>{runtimeStartupPending=null;if(bootFinishRequested){startupFinished=true;bootResolve()}});
      return runtimeStartupPending;
    }
    // A resumed runtime can be requested by Robe cleanup, a queued reply and
    // the nurse at the same time. Share the entire leased initialization, not
    // only the initial boot, and release the shared promise after settlement.
    runtimeStartupPending=Promise.resolve().then(async()=>{
      let runner;
      await api.run('warm',async()=>{lastInbox=null;runner=await action();return lastInbox||{ok:false,state:'incomplete',reason:'startup_inbox_unconfirmed'}},{startup:true});
      return runner;
    }).finally(()=>{runtimeStartupPending=null;if(bootFinishRequested){startupFinished=true;bootResolve()}});
    return runtimeStartupPending;
   },
   noteIncoming(at,threadKey){
    at=Number(at);activity.incoming(at,threadKey);
    if(threadKey&&Number.isFinite(at)&&at<=Date.now()+5000&&Date.now()-at<=3600000){const key=String(threadKey);const old=inboundByThread.get(key)||0;if(at>old){inboundByThread.delete(key);inboundByThread.set(key,at)}while(inboundByThread.size>256)inboundByThread.delete(inboundByThread.keys().next().value)}
   },
   noteConversationComplete(){activity.complete()},
   noteNetwork(){lastNetworkAt=clock()},
   noteSyncNetwork(){lastSyncNetworkAt=clock()},
   noteBootGate(result){lastBootGate={...result};onState(api.snapshot())},
   visitNetwork(page){return {connectedAt,lastNetworkAt:lastSyncNetworkAt,...(page?.__ctVirtusInboxNetwork?.network(connectedAt)||{pending:page?.__ctVirtusPendingInbox?.size||0})}},
   setHealthCheck(fn){healthCheck=fn},
   noteInbox(result){lastInbox={...result,at:clock()};onState(api.snapshot())},
   snapshot(){return {...turn.snapshot(),bootstrapOutcome,lastNetworkAt,humanHeld,human:humanControl?.status()||null,pilot:accountPilot,lastInbox,startupFinished,documentNavigations,lastDocumentNavigation,lastBootGate,rotation:rotationPolicy,lastReplyTiming,activity:activity.snapshot(),pendingBurst:burst.length,observer:{registered:!!observerOptions,lastTickAt:observerLastTickAt,skipReason:observerSkipReason,...cadence.snapshot(),guard:observerOptions?.describeGuard?.()||null}}},
   enterHuman(){return humanControl.enter()},
   leaveHuman(){return humanControl.leave()},
   renewHuman(){return humanControl.renew()},
   runHumanAction(action){return humanControl.runAction(action)},
   resumeHuman(validate){return humanControl.resume(validate)},
   humanStatus(){return humanControl.status()},
   canShareVisit(){return acceptsBurst&&!!activeLease&&activeLease.snapshot().healthy!==false&&!activeLease.snapshot().reconciliationOnly&&['warm','observe','engaged'].includes(visitIntent)&&!humanHeld&&!stopped},
   async run(intent,action,turnOptions){
    turnOptions?.signal?.throwIfAborted();
    // A known exhausted PIN cannot be fixed by repeatedly obtaining a chair.
    // Preserve the durable reply and recheck automatically after five minutes;
    // a verified healthy inbox or a human action can clear this wait sooner.
    const deferred=deferredTurn(intent,turnOptions);if(deferred)return deferred;
    if(intent==='reply'&&turnOptions?.readOnly!==true&&acceptsBurst&&activeLease&&!activeLease.snapshot().reconciliationOnly&&['warm','observe','engaged'].includes(visitIntent)&&!humanHeld&&burst.length<8){return new Promise((resolve,reject)=>burst.push({action,resolve,reject,signal:turnOptions?.signal}))}
    // A ready reply must request its higher-priority chair immediately instead
    // of waiting behind a passive visit that has not received any chair yet.
    if(intent==='reply')turn.cancelWaitingObservation();
    // Queued runtime work can keep canObserve() false. Let that existing work
    // repair an unverified inbox through the same bounded warm priority, rather
    // than waiting for a separate observer that cannot start until it finishes.
    const repair=['observe','engaged'].includes(intent)&&(!lastInbox||['incomplete','recovering_browser_document'].includes(lastInbox.state));
    return turn.run(repair?'warm':intent,async lease=>{
      activeLease=lease;rotationPolicy=lease.snapshot().rotation||rotationPolicy;visitIntent=intent;visitReplied=false;
      try{
        const reconnectAt=clock();connectedAt=reconnectAt;
        const pages=await browser.pages();
        for(const page of pages)try{await page.setOfflineMode(false)}catch{}
        if(intent==='human'||turnOptions?.startup===true||turnOptions?.readOnly===true)return await action(lease);
        // Reconnection must have a ready document before any account action.
        const page=pages.find(p=>/facebook\.com\/messages|messenger\.com/.test(p.url()))||pages[0];
        if(!page)throw Error('virtus_proxy_page_missing');
        await require('./virtusMessagesDocument').recoverBrowserError({page,onRecovery:e=>{api.noteInbox({ok:false,state:'recovering_browser_document',reason:e.reason});}});
        if(healthCheck&&intent!=='human'){
          const health=await healthCheck();
          if(!health.ok){const result={ok:false,state:'blocked',health:health.state,reason:health.reason,details:health.details||null};api.noteInbox(result);return result}
          const route=await require('./virtusInboxRoute').restore({page,healthCheck:()=>healthCheck(),onRecovery:e=>api.noteInbox({ok:false,state:'recovering_browser_document',reason:e.reason})});
          if(route.blocked){const result={ok:false,state:'blocked',health:route.blocked.state,reason:route.blocked.reason};api.noteInbox(result);return result}
        }
        try{await page.waitForFunction(()=>document.readyState!=='loading'&&!!document.body,{timeout:120000});}
        catch(error){
          if(error.name!=='TimeoutError')throw error;
          await require('./virtusMessagesDocument').ensure({page,onRecovery:e=>api.noteInbox({ok:false,state:'recovering_browser_document',reason:e.reason})});
        }
        const until=clock()+(dependencies.reconnectWaitMs??60000);
        while(lastNetworkAt<reconnectAt&&clock()<until&&!stopped)await new Promise(r=>setTimeout(r,250));
        if(lastNetworkAt<reconnectAt){
          // A broken document may have no surviving socket to produce a reconnect event.
          // A complete, quiet inbox must never be reloaded merely for being quiet.
          const documents=require('./virtusMessagesDocument');
          const state=await page.evaluate(documents.inspectDocument);
          if(!state.ready)await documents.ensure({page,onRecovery:e=>api.noteInbox({ok:false,state:'recovering_browser_document',reason:e.reason})});
          if(lastNetworkAt<reconnectAt)throw Error('virtus_reconnect_not_confirmed');
        }
        // A successful check from an earlier chair does not describe the
        // document after this reconnect. Repair a broken live page before reply.
        if(intent==='reply'&&lastInbox?.ok===true&&observerOptions){
          const document=await page.evaluate(require('./virtusMessagesDocument').inspectDocument);
          if(!document.ready)api.noteInbox({ok:false,state:'incomplete',reason:document.reason||'reply_document_unconfirmed'});
        }
        // A busy runtime queue can keep the passive observer from running.
        // Repair its unverified inbox on this same healthy chair before the
        // queued action proceeds, rather than waiting for an idle queue.
        if(lastInbox?.ok!==true&&observerOptions&&!turnOptions?.preparesInbox){
          const prepared=await observerOptions.prepareInbox();
          api.noteInbox(prepared||{ok:false,state:'incomplete',reason:'inbox_preparation_unconfirmed'});
          if(prepared?.ok!==true)return lastInbox;
        }
        if(intent==='reply'&&healthCheck){const health=await healthCheck();if(!health.ok)throw Error('virtus_account_blocked:'+health.state)}
        if(turnOptions?.retainForReply)acceptsBurst=true;
        const result=await action(lease);
        if(turnOptions?.retainForReply&&result?.ok!==false)await api.waitForReplies();
        return result;
      }finally{acceptsBurst=false;if(expectedSend?.delivery){deliveryLedger.markUncertain?.(expectedSend.delivery);expectedSend=null}visitIntent=null;activeLease=null;while(burst.length)burst.shift().reject(Error('virtus_visit_ended_before_reply'))}
      },{...turnOptions,beforeAcquire:()=>deferredTurn(intent,turnOptions)});
   },
   async beforeSend({threadKey,text,clientMessageId}={}){
    if(!activeLease)throw Error('virtus_send_without_turn');
    if(activeLease.snapshot().reconciliationOnly)throw Error('virtus_delivery_reconciliation_required');
    if(!threadKey||!String(text||'').trim())throw Error('virtus_send_identity_missing');
    const delivery=clientMessageId?deliveryLedger.begin({account:nome,id:String(clientMessageId),thread:threadKey,text}):null;
    expectedSend={threadKey:String(threadKey),text:String(text).replace(/\s+/g,' ').trim(),since:Date.now(),inboundAt:inboundByThread.get(String(threadKey))||null,delivery};outgoingEvidence=null;
    await activeLease.possibleSideEffect();
    const accepted=delivery&&deliveryLedger.read?.(nome,String(clientMessageId));
    if(accepted?.state==='confirmed'){outgoingEvidence=accepted.evidence;return {skipSubmit:true};}
    return {skipSubmit:false};
   },
   async reconcileSend({page,threadKey}) {
    if(!activeLease||activeLease.snapshot().healthy===false||humanHeld)throw Error('virtus_recovery_without_healthy_turn');
    if(!/^\d{12,20}$/.test(String(threadKey)))throw Error('virtus_recovery_thread_invalid');
    const started=Date.now();
    plannedNavigationReason='recover_previously_attempted_delivery';
    try{await page.goto('https://www.facebook.com/messages/t/'+threadKey+'/',{waitUntil:'domcontentloaded',timeout:60000})}
    finally{plannedNavigationReason=null}
    const until=Date.now()+(dependencies.recoverySyncTimeoutMs??30000);
    while(Date.now()<until&&!stopped) {
      if(activeLease.snapshot().healthy===false)throw Error('virtus_recovery_transport_lost');
      if(lastSyncNetworkAt>=started&&!(page.__ctVirtusPendingInbox?.size)&&Date.now()-lastSyncNetworkAt>=(dependencies.recoveryQuietMs??2500))return;
      await new Promise(resolve=>setTimeout(resolve,250));
    }
    throw Error('virtus_recovery_sync_incomplete');
   },
   recordOutgoing({threadKey,text,messageId,messageAt}={}){
    const hasReconciler=typeof deliveryLedger.recordServerEcho==='function';
    const receipt=messageId&&threadKey?deliveryLedger.recordServerEcho?.({account:nome,thread:String(threadKey),text:String(text||''),messageId:String(messageId),messageAt:Number(messageAt),onAmbiguous:details=>onState({...api.snapshot(),deliveryAmbiguous:details})}):null;
    if(!expectedSend||!messageId||String(threadKey)!==expectedSend.threadKey)return;
    if(expectedSend.delivery&&hasReconciler){
      if(receipt?.state!=='confirmed'||receipt.id!==expectedSend.delivery.id)return;
      outgoingEvidence=receipt.evidence;return;
    }
    if(String(text||'').replace(/\s+/g,' ').trim()!==expectedSend.text)return;
    if(!Number.isFinite(Number(messageAt))||Number(messageAt)<expectedSend.since-2000)return;
    const evidence={messageId:String(messageId),messageAt:Number(messageAt),...(expectedSend.delivery?{source:"facebook_server_event",account:nome,thread:expectedSend.delivery.thread,clientMessageId:expectedSend.delivery.id,attemptId:expectedSend.delivery.attemptId,contentHash:expectedSend.delivery.contentHash}:{})};
    if(expectedSend.delivery)deliveryLedger.confirm(expectedSend.delivery,evidence);
    outgoingEvidence=evidence;
   },
   async confirmSend(){
    if(!activeLease||!expectedSend)throw Error('virtus_send_without_turn');
    const until=Date.now()+(dependencies.confirmationTimeoutMs||45000);
    while(!outgoingEvidence&&Date.now()<until&&!stopped)await new Promise(r=>setTimeout(r,250));
    if(!outgoingEvidence)throw Error('virtus_send_server_ack_unconfirmed');
    if(expectedSend.delivery)deliveryLedger.confirm(expectedSend.delivery,outgoingEvidence);
    await activeLease.confirm();visitReplied=true;activity.replied(expectedSend.threadKey);
    const now=Date.now();lastReplyTiming={confirmedAt:now,operationId:activeLease.operationId||turn.snapshot().operationId,intent:visitIntent,messageId:outgoingEvidence.messageId,serverMessageAt:outgoingEvidence.messageAt,clientMessageId:expectedSend.delivery?.id||null,sendToConfirmationMs:now-expectedSend.since,customerToConfirmationMs:expectedSend.inboundAt&&now>=expectedSend.inboundAt?now-expectedSend.inboundAt:null};onState(api.snapshot());expectedSend=null;return outgoingEvidence;
   },
   async performVisit(options){
    acceptsBurst=true;
    try{
    const prepared=await options.prepareInbox();api.noteInbox(prepared);
    if(prepared?.ok===false)return prepared;
    await api.waitForReplies();return prepared;
    }finally{acceptsBurst=false}
   },
   async waitForReplies(){
    const start=clock();let sawNetwork=lastNetworkAt>0;
    while(clock()-start<Math.max(30000,Math.min(replyWaitMs,activity.snapshot().waitUntil-start))&&!stopped&&!humanHeld){
      if(!activeLease||activeLease.snapshot().healthy===false||turn.closed)throw Error('virtus_reply_wait_transport_lost');
      if(lastNetworkAt>=start)sawNetwork=true;
      while(burst.length){const job=burst.shift();visitReplied=true;try{job.signal?.throwIfAborted();if(healthCheck){const health=await healthCheck();if(!health.ok)throw Error('virtus_account_blocked:'+health.state)}job.resolve(await job.action(activeLease))}catch(error){job.reject(error)}}
      if(sawNetwork&&clock()-lastNetworkAt>=2500&&!activity.snapshot().waitingBriefly)break;
      await (dependencies.visitSleep||(ms=>new Promise(r=>setTimeout(r,ms))))(500);
    }
    if(!sawNetwork)throw Error('virtus_reconnect_not_confirmed');
   },
   async visitOnLease(lease){
    if(lease.accountId!==nome||lease.snapshot().healthy!==true)throw Error('virtus_shared_lease_identity_invalid');
    if(stopped||humanHeld||!observerOptions&&!postPublishResume)return {ok:true,skipped:true,reason:'virtus_not_available'};
    if(['online','releasing'].includes(turn.state)||turn.currentIntent==='reply'&&turn.state==='waiting')return {ok:true,skipped:true,reason:'virtus_already_has_turn'};
    if(!observerOptions&&postPublishResume){
      const resume=postPublishResume;postPublishResume=null;turn.cancelWaitingObservation();lastObserveAttemptAt=clock();
      return api.run('warm',async()=>{
        lastInbox=null;borrowedStartup=true;acceptsBurst=true;
        try{await resume()}finally{borrowedStartup=false}
        if(!observerOptions||lastInbox?.ok!==true)return lastInbox||{ok:false,state:'incomplete',reason:'shared_runtime_startup_unconfirmed'};
        await api.waitForReplies();return lastInbox;
      },{lease,startup:true});
    }
    const options=observerOptions;if(!await options.canObserve())return {ok:true,skipped:true,reason:'virtus_observer_guard'};turn.cancelWaitingObservation();lastObserveAttemptAt=clock();
    return api.run('warm',()=>api.performVisit(options),{lease,preparesInbox:true});
   },
   setPostPublishResume(resume){postPublishResume=typeof resume==='function'?resume:null},
   stopObserver(version){if(version!==undefined&&version!==observerVersion)return;observerOptions=null;(dependencies.clearObserverInterval||clearInterval)(timer);timer=null},
   startObserver({canObserve=()=>true,prepareInbox=async()=>{},describeGuard=()=>null}={}){
    observerOptions={canObserve,prepareInbox,describeGuard};const version=++observerVersion;
    // The warm startup already collected and verified this inbox. Schedule
    // the first passive visit from that proof, rather than immediately adding
    // a second turn for every browser when the opening barrier is released.
    if(!lastObserveAttemptAt&&lastInbox?.ok===true&&Number.isFinite(lastInbox.at)){
      lastObserveAttemptAt=lastInbox.at;
      if(!cadence.snapshot().lastReleasedAt)cadence.released({engaged:activity.snapshot().engaged,policy:rotationPolicy,override:dependencies.revisitMs});
    }
    if(timer)return version;
    const tick=async()=>{
      const options=observerOptions;observerLastTickAt=Date.now();
      observerSkipReason=stopped||turn.closed?'closed':humanHeld?'human':observerBusy?'busy':!browser?.isConnected()?'browser_disconnected':!options?'unregistered':!options.canObserve()?'runtime_guard':null;
      if(observerSkipReason==='closed'){if(stopped)api.stopObserver();return}
      if(observerSkipReason)return;
      if(cadence.snapshot().remainingMs>0){observerSkipReason='revisit_interval';return}
      const needsStartupRepair=!lastInbox||['incomplete','recovering_browser_document'].includes(lastInbox.state);
      const target=activity.snapshot().engaged?rotationPolicy?.hotIntervalMs:rotationPolicy?.coldIntervalMs;
      const revisitMs=dependencies.revisitMs??(needsStartupRepair?60000:Math.max(15000,Math.min(1800000,Number(target)||(activity.snapshot().engaged?15000:60000))));
      if(lastObserveAttemptAt&&clock()-lastObserveAttemptAt<revisitMs){observerSkipReason='revisit_interval';return}
      lastObserveAttemptAt=clock();observerBusy=true;
      try{await api.run(needsStartupRepair?'warm':activity.snapshot().engaged?'engaged':'observe',()=>api.performVisit(options),{preparesInbox:true,cadenced:'observer'})}catch(error){if(error.message!=='virtus_observation_superseded_by_human')api.noteInbox({ok:false,state:'incomplete',reason:String(error.message||error),details:error.details||null});onState({...api.snapshot(),error:String(error.message||error)})}
      finally{observerBusy=false}
    };
    timer=(dependencies.setObserverInterval||setInterval)(()=>tick().catch(error=>onState({...api.snapshot(),error:String(error.message||error)})),5000);timer.unref?.();return version;
   },
   async close(){if(stopped)return;stopped=true;(dependencies.clearClosedBrowserInterval||clearInterval)(closedBrowserTimer);closedBrowserTimer=null;api.stopObserver();await humanControl.leave();bootResolve();await turn.close()}
  };
  humanControl=new(require('./humanProxyLease').HumanProxyLease)({run:(action,options)=>api.run('human',action,options),beforeEnter:()=>{api.finishBoot();turn.cancelWaitingObservation()},lease:()=>activeLease,state:()=>turn.state,holding:value=>{humanHeld=value},notify:()=>onState(api.snapshot()),spanMs:dependencies.humanLeaseMs||300000});
  return api;
 }catch(error){await rail.close();throw error}
}
function accountStillWanted(nome){
 try{const fs=require('node:fs'),path=require('node:path');const desired=JSON.parse(fs.readFileSync(path.join(__dirname,'../dados/desired.json'),'utf8'));return desired.perfis?.[nome]?.active===true}catch{return false}
}
function readPilot(){
 const fs=require('node:fs'),path=require('node:path');
 const file=path.join(__dirname,'../dados/carrier_v2_private/virtus_pilot.json');
 try{const value=JSON.parse(fs.readFileSync(file,'utf8'));if(value.enabled!==true)return null;if(value.version!==1||typeof value.accountId!=='string'||!value.accountId.trim()||value.accountId.length>128)throw Error('virtus_pilot_config_invalid');return value}catch(error){if(error.code==='ENOENT')return null;throw error}
}
module.exports={create};
