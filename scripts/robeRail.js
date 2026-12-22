'use strict';

const http = require('http');
const https = require('https');
const net = require('net');
const tls = require('tls');
const {
  newPageDaConta,
} = require('./browser.js');
const stepLog = require('./stepLog.js');

function readExit(payload) {
  const maxmind = payload && payload.providers && payload.providers.maxmind ? payload.providers.maxmind : {};
  return {
    asn: String(maxmind.asn || ''),
    country: String(maxmind.country || ''),
    ip: payload && payload.ip ? String(payload.ip) : ''
  };
}

function createSwitch({ connectTimeoutMs = 30000, requireProxy = false } = {}) {
  if (!Number.isSafeInteger(connectTimeoutMs) || connectTimeoutMs < 1) throw Error('invalid_connect_timeout');
  const sockets = new Set();
  let upstream = null;
  let proofHost = null, proofBlocked = 0;
  let bytesToProxy = 0;
  const traffic = { directUp: 0, directDown: 0, proxyUp: 0, proxyDown: 0 };
  let boundPort = 0;
  const server = http.createServer();
  server.timeout = 0;
  server.requestTimeout = 0;
  server.headersTimeout = 0;
  server.keepAliveTimeout = 0;
  server.on('error', () => {});
  server.on('request', (_req, res) => {
    try { res.writeHead(405); res.end(); } catch {}
  });

  function track(socket) {
    if (!socket) return;
    sockets.add(socket);
    socket.setTimeout(0);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => { try { socket.destroy(); } catch {} });
  }

  function cut() {
    for (const socket of Array.from(sockets)) {
      try { socket.destroy(); } catch {}
    }
    sockets.clear();
  }

  server.on('connect', (req, client, head) => {
    track(client);
    const raw = String(req.url || '');
    const colon = raw.lastIndexOf(':');
    const host = colon > 0 ? raw.slice(0, colon) : raw;
    const port = colon > 0 ? Number(raw.slice(colon + 1)) || 443 : 443;
    const hop = upstream;
    if (proofHost && (host.toLowerCase() !== proofHost || port !== 443)) {
      proofBlocked++;
      client.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    if (!hop && requireProxy) {
      client.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    let dest;
    let established = false;
    let failed = false;
    const timer = setTimeout(() => fail(), connectTimeoutMs);
    timer.unref();
    const fail = () => {
      if (failed) return;
      failed = true;
      clearTimeout(timer);
      if (!client.destroyed) {
        if (established) client.destroy();
        else client.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      }
      if (dest) dest.destroy();
    };
    // Ler FIN/cancelamento enquanto o CONNECT aguarda upstream, sem perder
    // bytes TLS antecipados nem permitir buffer ilimitado antes do HTTP 200.
    const earlyData = chunk => {
      if ((head?.length || 0) + chunk.length > 65536) { fail(); return; }
      head = head?.length ? Buffer.concat([head, chunk]) : chunk;
    };
    client.on('data', earlyData);
    client.on('end', () => { if (!established) fail(); });
    client.resume();
    const bindDestination = socket => {
      dest = socket;
      track(dest);
      client.on('close', () => { clearTimeout(timer); dest.destroy(); });
      dest.on('error', fail);
      dest.on('end', () => { if (!established) fail(); });
      dest.on('close', () => {
        clearTimeout(timer);
        if (!established) fail();
        else if (!dest.readableEnded && !client.destroyed) client.destroy();
      });
    };
    const connected = () => {
      if (failed || client.destroyed) { dest.destroy(); return false; }
      established = true;
      clearTimeout(timer);
      client.removeListener('data', earlyData);
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      return true;
    };
    if (!hop) {
      bindDestination(net.connect(port, host));
      dest.on('connect', () => {
        if (!connected()) return;
        if (head && head.length) { traffic.directUp += head.length; dest.write(head); }
        client.on('data', chunk => { traffic.directUp += chunk.length; });
        dest.on('data', chunk => { traffic.directDown += chunk.length; });
        dest.pipe(client);
        client.pipe(dest);
      });
      return;
    }
    bindDestination(net.connect(hop.port, hop.host));
    dest.on('data', chunk => { traffic.proxyDown += chunk.length; });
    let buf = Buffer.alloc(0);
    const onProxyResponse = (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      const idx = buf.indexOf('\r\n\r\n');
      if (idx < 0) { if (buf.length > 16384) fail(); return; }
      if (idx > 16384) { fail(); return; }
      dest.removeListener('data', onProxyResponse);
      const header = buf.slice(0, idx).toString('latin1');
      const rest = buf.slice(idx + 4);
      if (!/^HTTP\/1\.[01] 200/i.test(header)) { fail(); return; }
      if (!connected()) return;
      if (rest.length) client.write(rest);
      if (head && head.length) { bytesToProxy += head.length; traffic.proxyUp += head.length; dest.write(head); }
      dest.pipe(client);
      client.on('data', (chunk) => {
        if (chunk && chunk.length) { bytesToProxy += chunk.length; traffic.proxyUp += chunk.length; }
      });
      client.pipe(dest);
    };
    dest.on('data', onProxyResponse);
    dest.on('connect', () => {
      const token = Buffer.from(`${hop.user}:${hop.pass}`).toString('base64');
      const connectRequest =
        `CONNECT ${host}:${port} HTTP/1.1\r\n` +
        `Host: ${host}:${port}\r\n` +
        `Proxy-Authorization: Basic ${token}\r\n` +
        `Proxy-Connection: keep-alive\r\n\r\n`;
      traffic.proxyUp += Buffer.byteLength(connectRequest);
      dest.write(connectRequest);
    });
  });

  function listen() {
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        boundPort = addr && addr.port ? addr.port : 0;
        resolve(boundPort);
      });
    });
  }

  return {
    listen,
    port() { return boundPort; },
    flip(next, {proofHost: nextProofHost = null} = {}) { upstream = next || null; proofHost = next ? nextProofHost : null; proofBlocked = 0; cut(); },
    allowTraffic() { proofHost = null; },
    proofGateSnapshot() { return {active: !!proofHost, blocked: proofBlocked}; },
    phoneHop: null,
    setPhoneHop(hop) { this.phoneHop = hop || null; if (this.phoneHop) upstream = this.phoneHop; },
    backToDirect() { upstream = this.phoneHop || null; cut(); },
    bytesToProxy() { return bytesToProxy; },
    trafficSnapshot() { return { ...traffic }; },
    close() {
      cut();
      return new Promise((resolve) => server.close(() => resolve()));
    }
  };
}

function proveThroughRail(port, { target = 'oxylabs' } = {}) {
  const endpoint = target === 'oxylabs' ? { host: 'ip.oxylabs.io', path: '/location' }
    : target === 'ipify' ? { host: 'api.ipify.org', path: '/?format=json' } : null;
  if (!endpoint) return Promise.reject(new Error('prove_target_invalid'));
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, '127.0.0.1');
    let headerBytes = Buffer.alloc(0), settled = false, agent, request;
    let phase = 'proxy_connect';
    const finish = (error, body) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { if (request) request.destroy(); } catch {}
      try { if (agent) agent.destroy(); } catch {}
      try { sock.destroy(); } catch {}
      if (error) reject(error); else resolve(body);
    };
    const timer = setTimeout(() => finish(new Error('prove_timeout:' + phase)), 20000);
    sock.on('error', error => finish(error));
    const onHead = chunk => {
      headerBytes = Buffer.concat([headerBytes, chunk]);
      const cut = headerBytes.indexOf('\r\n\r\n');
      if (cut < 0) return;
      sock.removeListener('data', onHead);
      const header = headerBytes.subarray(0, cut).toString('latin1');
      if (!/^HTTP\/1\.[01] 200/i.test(header)) {
        finish(new Error(header.split('\r\n')[0] || 'prove_connect_failed'));
        return;
      }
      const rest = headerBytes.subarray(cut + 4);
      if (rest.length) sock.unshift(rest);
      phase = 'tls';
      const secure = tls.connect({ socket: sock, servername: endpoint.host });
      secure.once('secureConnect', () => { phase = 'http_headers'; });
      secure.on('error', error => finish(error));
      agent = new https.Agent({ keepAlive: false, maxSockets: 1 });
      agent.createConnection = () => secure;
      // IncomingMessage termina ao completar Content-Length/chunked; não espera
      // o túnel TCP fechar, e decodifica os chunks antes de entregar o JSON.
      request = https.request({ hostname: endpoint.host, path: endpoint.path, method: 'GET',
        headers: { Connection: 'close' }, agent }, response => {
        phase = 'http_body';
        if (response.statusCode !== 200) {
          finish(new Error('prove_http_status:' + response.statusCode));
          return;
        }
        const chunks = [];
        let bytes = 0;
        response.on('data', chunk => {
          bytes += chunk.length;
          if (bytes > 262144) return finish(new Error('prove_response_too_large'));
          chunks.push(chunk);
        });
        response.on('aborted', () => finish(new Error('prove_http_aborted')));
        response.on('error', error => finish(error));
        response.on('end', () => finish(null, Buffer.concat(chunks).toString('utf8')));
      });
      request.on('error', error => finish(error));
      request.end();
    };
    sock.on('data', onHead);
    sock.on('connect', () => sock.write('CONNECT ' + endpoint.host + ':443 HTTP/1.1\r\nHost: ' + endpoint.host + ':443\r\n\r\n'));
  });
}

async function soleCreatePage(browser, nome) {
  if(browser.__ctUnifiedDirect)return browser.__ctUnifiedDirect.primaryPage();
  const rail=browser.__ctRobeRail;
  if(rail?.workPage&&!rail.workPage.isClosed())return rail.workPage;
  const pages=await browser.pages();
  const main=pages.find(page=>/facebook\.com\/messages|messenger\.com\//i.test(page.url()))||pages[0];
  const existing=pages.find(page=>page!==main&&!page.isClosed()&&!/facebook\.com\/messages|messenger\.com\//i.test(page.url()));
  // A dedicated handoff owns the whole Chrome. Never repurpose a shared
  // Virtus page or a page whose initial document is not the empty launch tab.
  const reuseRoot=!!rail&&browser.__ctNetworkPurpose==='account-work'&&pages.length===1&&
    !main.isClosed()&&main.url()==='about:blank';
  const page=reuseRoot?main:existing||await newPageDaConta(browser,nome,{source:'shared_account_work'});
  if(browser.__ctAttachBatchSignal)await browser.__ctAttachBatchSignal(page);
  if(rail){
    rail.workPage=page;
    if(reuseRoot)rail.primaryWorkPage=page;
    try{
      stepLog.appendJSONL(nome,'robe',{step:'work_tab_selected',purpose:rail.purpose,
        mode:reuseRoot?'dedicated_primary':existing?'secondary_existing':'secondary_created',
        tabIndex:reuseRoot?0:existing?pages.indexOf(page):pages.length,pagesBefore:pages.length});
    }catch{}
  }
  return page;
}

const isolatedProfiles = new Set();

async function openRobeRail({ nome, cookies, liveBrowser, purpose = 'publish', proxyRequired = true, deadlineAt = 0, batchSize }) {
  const profileKey=String(nome||'').trim();if(!profileKey)throw Error('isolated_profile_required');
  const known=await require('./manifestStore').read(nome);
  const blocked=require('./accountSecurityGate').fromFlags(known?.accountFlags);if(blocked)throw Error('account_security:'+blocked);
  if(isolatedProfiles.has(profileKey))throw Error('isolated_flow_busy');
  const browser=require('./accountBrowserHost').requireBrowser(nome,liveBrowser);
  // Manual inspection can open the same direct Chrome before Virtus starts.
  // Install its shared UI scope instead of demanding a nonexistent 5G rail.
  if(!browser.__ctUnifiedDirect&&!proxyRequired&&!browser.__ctVirtusProxy&&require('./accountDirectSession').enabled()){
    require('./accountDirectSession').install(browser,nome,{onEvent:row=>stepLog.appendJSONL(nome,'robe',row)});
  }
  if(browser.__ctUnifiedDirect)return require('./directAccountRail').open({nome,browser,purpose,batchSize,
    onEvent:row=>stepLog.appendJSONL(nome,'robe',row)});
  if(!browser.__ctVirtusProxy&&proxyRequired){
    const handoff=await require('./accountBrowserHost').openWork(nome,browser,{purpose});
    try{
      const result=await openRobeRail({nome,liveBrowser:handoff.browser,purpose,proxyRequired,deadlineAt,batchSize});
      const destroy=result.destroy.bind(result);
      result.hybrid=true;
      result.destroy=async options=>{try{await destroy(options)}finally{await handoff.close()}};
      return result;
    }catch(error){try{await handoff.close()}catch{}throw error;}
  }
  const transport=browser.__ctVirtusProxy;
  if(!transport?.openAccountWork)throw Error('account_shared_transport_unavailable');
  if(!proxyRequired)throw Error('account_work_requires_5g');
  const rail=transport.turn.rail;
  const port=Number(transport.proxyServer.split(':').pop());
  const previous={flow:browser.__ctIsolatedFlow,rail:browser.__ctRobeRail,robe:browser._robeActiveFor};
  let originalPages=new Set();
  let evidence=null,phoneUsed=false,carrierOperation=null,mobileProof=null,scope=null,sharedApi=null;
  const carrierAbort=new AbortController();
  let clickTraffic=null,destroyed=false,activePurpose=purpose,cycleBusy=false,publicationStage;
  const effectStage=()=>purpose!=='publish'?undefined:activePurpose==='publish'?publicationStage:activePurpose==='id'?'identity':activePurpose;
  const closeWorkPages=async()=>{
    for(const page of await browser.pages()){
      if(page===sharedApi?.primaryWorkPage)continue; // host closes this Chrome after releasing the work scope
      if((originalPages.has(page)&&page!==sharedApi?.workPage)||/facebook\.com\/messages|messenger\.com\//i.test(page.url()))continue;
      await page.close({runBeforeUnload:false});
    }
  };
  const restore=()=>{
    browser.__ctIsolatedFlow=previous.flow;browser.__ctRobeRail=previous.rail;
    if(previous.robe===undefined)delete browser._robeActiveFor;else browser._robeActiveFor=previous.robe;
  };
  isolatedProfiles.add(profileKey);
  try {
    originalPages=new Set(await browser.pages());
    browser._robeActiveFor=nome;
    scope=await transport.openAccountWork(async options=>{
      const cp2=require('./carrierV2/accountOperation');await cp2.ensureConfig();
      if(cp2.readConfig()&&['publish','renew','id'].includes(purpose)){
        carrierOperation=await cp2.begin({nome,purpose,...(batchSize===undefined?{}:{batchSize}),signal:options.signal,isReady:async()=>!destroyed,
          onWait:status=>stepLog.appendJSONL(nome,'robe',{step:'carrier_v2_wait',purpose,state:status.state,operationId:status.operationId})});
        return carrierOperation;
      }
      if(!require('./phoneProxyMode').isEnabled())throw Error('phone_proxy_not_configured');
      phoneUsed=true;const hop=await require('./phoneProxyMode').hopForPublish(nome,{deadlineAt});
      return {hop,snapshot:()=>({healthy:true}),close:async()=>{}};
    });
    if(proxyRequired){mobileProof=readExit(JSON.parse(await proveThroughRail(port,{target:'ipify'})));if(!mobileProof.ip)throw Error('mobile_proof_missing')}
    stepLog.appendJSONL(nome,'robe',{step:'robe_rail_open',purpose,profile:'shared_native',cookieSource:'native_profile',cookiesInjected:0,
      robePid:browser.process?.()?.pid||null,virtusPid:browser.process?.()?.pid||null});
    const api = {
      browser,
      purpose,
      operationSnapshot:()=>{const state=carrierOperation?.snapshot();return state?{...state,healthy:state.healthy===true&&transport.turn.state==='online'}:null},
      async withStage(kind,action){
        if(purpose!=='publish'||!['id','renew','virtus'].includes(kind)||cycleBusy)throw Error('account_cycle_stage_busy');
        const state=carrierOperation?.snapshot();
        if(state?.healthy===false)throw Error('account_cycle_transport_not_healthy');
        if(state?.sent&&state.result!=='confirmed'&&state.stages?.publish?.state!=='confirmed')throw Error('account_cycle_publication_unconfirmed');
        const limit=state?.absoluteDeadline?state.absoluteDeadline*1000:Date.now()+1200000;
        if(limit-Date.now()<30000)throw Error('account_cycle_budget_exhausted');
        cycleBusy=true;const previous=browser.__ctIsolatedFlow;
        activePurpose=kind;if(evidence){evidence.cleanup();evidence=null;}clickTraffic=null;
        browser.__ctIsolatedFlow={kind,proxyRequired,rail:api,deadlineAt:limit-5000,shared:true};
        try{stepLog.appendJSONL(nome,'robe',{step:'account_cycle_stage_begin',kind,operationId:state?.operationId||null});return await action();}
        finally{if(evidence){evidence.cleanup();evidence=null;}activePurpose=purpose;browser.__ctIsolatedFlow=previous;cycleBusy=false;}
      },
      proxyRequired,
      beginPublication(index) {
        if(destroyed||cycleBusy||activePurpose!=='publish'||!Number.isSafeInteger(index)||index<1||index>(batchSize||1))throw Error('account_batch_stage_invalid');
        const state=carrierOperation?.snapshot();
        const previous=index===2?'publish':`publish_${index-1}`;
        if(index>1&&state&&state.stages?.[previous]?.state!=='confirmed')throw Error('account_batch_previous_unconfirmed');
        if(state?.healthy===false)throw Error('account_cycle_transport_not_healthy');
        publicationStage=index>1?`publish_${index}`:undefined;
        evidence?.cleanup();evidence=null;clickTraffic=null;
      },
      async confirmPublication() { if(carrierOperation)await carrierOperation.confirm(publicationStage); },
      borrowLease(){
        if(!carrierOperation||activePurpose!=='virtus'||destroyed)throw Error('account_cycle_borrow_not_allowed');
        return {accountId:nome,operationId:carrierOperation.operationId,hop:carrierOperation.hop,
          snapshot:()=>({...carrierOperation.snapshot(),healthy:!destroyed&&carrierOperation.snapshot().healthy}),
          possibleSideEffect:()=>carrierOperation.possibleSideEffect('virtus'),confirm:()=>carrierOperation.confirm('virtus'),close:async()=>{}};
      },
      async checkVirtus(session){
        if(browser.__ctNetworkPurpose==='account-work')return {ok:true,skipped:true,reason:'passive_signal_only'};
        if(!carrierOperation)return {ok:true,skipped:true,reason:'shared_lease_unavailable'};
        return api.withStage('virtus',async()=>{
          for(const work of await browser.pages())if(!/facebook\.com\/messages|messenger\.com\//i.test(work.url()))try{await work.setOfflineMode(true)}catch{}
          return session.visitWithinAccountWork();
        });
      },
      isProxyArmed: proxyRequired && !!mobileProof,
      async armAndProve(page) {
        if (!proxyRequired) return { ok: true, skipped: true, provider: 'direct' };
        if (destroyed || carrierAbort.signal.aborted || !browser.isConnected() || page.isClosed()) throw Error('mobile_session_closed');
        if (!api.isProxyArmed || !mobileProof) throw Error('mobile_route_not_armed');
        if(transport.turn.state!=='online')throw Error('account_work_turn_not_online');
        if (carrierOperation?.snapshot().healthy === false) throw Error('mobile_transport_not_healthy');
        await require('./accountSecurityGate').assertAllowed(page,nome);
    await require('./workAuthentication').assertAuthenticated(page,nome);
        if (!evidence && (activePurpose === 'publish' || activePurpose === 'renew')) evidence = require('./robePublishEvidence').watch(page, {operation:activePurpose});
        return { ok: true, provider: carrierOperation ? 'carrier_v2' : 'phone', alreadyArmed: true, ...mobileProof };
      },
      trafficSnapshot() { return rail.trafficSnapshot(); },
      bytesToProxy() { return rail.bytesToProxy(); },
      async markPublishClick() {
        if(carrierOperation)await carrierOperation.possibleSideEffect(effectStage());
        clickTraffic = rail.trafficSnapshot();
        if (evidence) evidence.arm();
        stepLog.appendJSONL(nome || 'system', 'robe', { step: 'robe_rail_publish_click', purpose:activePurpose, trafficBeforeClick: clickTraffic });
      },
      async waitPublishTransport() {
        const until = Date.now() + 30000;
        let snap = evidence ? evidence.snapshot() : {};
        while (Date.now() < until && (!snap.finished || snap.bodyPending) && !snap.failed) {
          await new Promise(resolve => setTimeout(resolve, 100));
          snap = evidence ? evidence.snapshot() : {};
        }
        const total = rail.trafficSnapshot();
        const afterClick = clickTraffic ? {
          up: total.proxyUp - clickTraffic.proxyUp,
          down: total.proxyDown - clickTraffic.proxyDown
        } : null;
        const confirmed = activePurpose === 'renew' ? snap.operationConfirmed === true : snap.creationConfirmed === true;
        const result = { ok: snap.transportOk === true && confirmed, ...snap, purpose:activePurpose, traffic: total, afterClick, provider: 'phone' };
        if(result.ok&&carrierOperation)await carrierOperation.confirm(effectStage());
        stepLog.appendJSONL(nome || 'system', 'robe', { step: 'robe_rail_publish_transport', ...result });
        return result;
      },
      async backToDirect() { /* 5G remains armed until the shared turn ends. */ },
      async releaseProxy() { /* Only destroy releases this account work's chair. */ },
      async destroy(opts) {
        if (destroyed) return;
        destroyed=true;carrierAbort.abort(Error('account_work_closed'));evidence?.cleanup();
        let failure;
        try{await closeWorkPages()}catch(error){failure=error}
        restore();
        try{await scope?.close()}catch(error){failure=failure||error}
        try{if(carrierOperation)await carrierOperation.close()}catch(error){failure=failure||error;stepLog.appendJSONL(nome,'robe',{step:'carrier_v2_close_pending',purpose,error:String(error.message||error)})}
        try{if(phoneUsed)await require('./phoneProxyMode').releaseSession(nome)}catch(error){failure=failure||error}
        isolatedProfiles.delete(profileKey);
        stepLog.appendJSONL(nome,'robe',{step:'robe_rail_dead',purpose,kept:true,profile:'shared_native',pid:browser.process?.()?.pid||null});
        if(failure)throw failure;
      }
    };
    sharedApi=api;
    api.markIdentityStart=async()=>{if(carrierOperation)await carrierOperation.possibleSideEffect(purpose==='publish'?'identity':undefined)};
    api.confirmIdentity=async()=>{if(carrierOperation)await carrierOperation.confirm(purpose==='publish'?'identity':undefined)};
    browser.__ctRobeRail = api;
    browser.__ctIsolatedFlow = { kind: purpose, proxyRequired, rail: api, sharedNative:true };
    if(purpose!=='publish')api.workPage=await soleCreatePage(browser,nome);
    return api;
  } catch (e) {
    const error = String(e?.message || e).slice(0,180);
    try { stepLog.appendJSONL(nome || 'system','robe',{step:'carrier_v2_admission_failed',purpose,error,code:String(e?.code||''),cause:String(e?.cause?.code||'')}); } catch {}
    if (evidence) evidence.cleanup();
    if(scope)try { await closeWorkPages(); } catch {}
    restore();try { await scope?.close(); } catch {}
    try { if (carrierOperation) await carrierOperation.close(); } catch {}
    try { if (phoneUsed) await require('./phoneProxyMode').releaseSession(nome); } catch {}
    isolatedProfiles.delete(profileKey);
    throw e;
  }
}

module.exports = { openRobeRail, readExit, soleCreatePage, proveThroughRail, createDirectSwitch: createSwitch };
