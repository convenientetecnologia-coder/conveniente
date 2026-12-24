'use strict';
const gates = require('./accountDirectUi');
function enabled(config = require('./serverConfig').readServerConfigEffective()) {
  return config?.virtus?.sessionRhythm?.enabled === true;
}
function install(browser, nome, { config, onEvent = () => {} } = {}) {
  if (!enabled(config)) return null;
  if (browser.__ctUnifiedDirect) {
    if(browser.__ctUnifiedDirect.nome!==nome)throw Error('unified_session_account_mismatch');
    return browser.__ctUnifiedDirect;
  }
  if (browser.__ctVirtusProxy || browser.__ctNetworkPurpose === 'account-work') throw Error('unified_session_requires_direct_browser');
  const args = browser.process?.()?.spawnargs;
  if (args && (!args.includes('--no-proxy-server') || args.some(a => /^--proxy-server(?:=|$)/.test(a)))) throw Error('unified_session_direct_transport_unconfirmed');
  const ui = gates.create({ onEvent: row => onEvent({ nome, ...row }) });
  const session = { nome, ui, page: null,
    async primaryPage() {
      if (session.page && !session.page.isClosed()) return session.page;
      const pages = (await browser.pages()).filter(p => !p.isClosed());
      if (pages.length !== 1) throw Error('unified_session_primary_page_unconfirmed');
      session.page = pages[0]; session.page.__ctUnifiedAccountPage = true;
      return session.page;
    }
  };
  browser.__ctUnifiedDirect = session;
  browser.once('disconnected', () => ui.close());
  return session;
}
async function prepare(browser,nome,options={}){
  const session=install(browser,nome,options);if(!session)return null;
  if(session.page&&!session.page.isClosed())return session;
  const pages=(await browser.pages()).filter(p=>!p.isClosed());
  const marked=pages.filter(p=>p.__ctUnifiedAccountPage===true);
  const messages=pages.filter(p=>{try{return /^https:\/\/(?:www\.|web\.)?facebook\.com\/messages(?:\/|\?|$)/i.test(p.url());}catch{return false;}});
  const page=marked.length===1?marked[0]:messages.length===1?messages[0]:pages.length===1?pages[0]:null;
  if(!page)throw Error('unified_session_primary_page_unconfirmed');
  session.page=page;page.__ctUnifiedAccountPage=true;
  try{options.onEvent?.({step:'account_direct_primary_bound',existingPages:pages.length,selectedFrom:marked.length===1?'marked':messages.length===1?'messages':'single'});}catch{}
  return session;
}
async function waitForRuntime(runtime,{timeoutMs=15000}={}){
  let timer;
  try{return await Promise.race([
    Promise.resolve(runtime).catch(()=>null),
    new Promise(resolve=>{timer=setTimeout(()=>resolve(null),timeoutMs);})
  ]);}
  finally{clearTimeout(timer);}
}
async function waitStartupLanding(page,{interrupt=()=>false,clock=Date.now,random=Math.random,
  sleep=ms=>new Promise(r=>setTimeout(r,ms)),onEvent=()=>{}}={}){
  const home=()=>{try{const u=new URL(page.url());return ['facebook.com','www.facebook.com','web.facebook.com'].includes(u.hostname)&&/^\/(?:home\.php)?$/.test(u.pathname);}catch{return false;}};
  if(!home())return {waited:false,reason:'not_home'};
  const started=clock(),durationMs=8000+Math.floor(Math.max(0,Math.min(.999999,random()))*6001);
  const emit=row=>{try{onEvent({event:'direct_startup_landing_wait',...row});}catch{}};
  emit({stage:'start',durationMs});
  // This is a bounded pause on an already open page, never a route, reload or
  // extra goto. Ready CT replies and operator control can preempt it every 250ms.
  while(clock()-started<durationMs){
    if(page.isClosed?.()||!home()||interrupt()){
      const result={waited:false,reason:'priority_work',elapsedMs:clock()-started};emit({stage:'yield',...result});return result;
    }
    await sleep(Math.min(250,durationMs-(clock()-started)));
  }
  const result={waited:true,elapsedMs:clock()-started};emit({stage:'done',...result});return result;
}
module.exports = { enabled, install, prepare, waitForRuntime, waitStartupLanding };
