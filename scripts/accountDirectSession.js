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
async function waitForRuntime(runtime,{timeoutMs=15000}={}){
  let timer;
  try{return await Promise.race([
    Promise.resolve(runtime).catch(()=>null),
    new Promise(resolve=>{timer=setTimeout(()=>resolve(null),timeoutMs);})
  ]);}
  finally{clearTimeout(timer);}
}
module.exports = { enabled, install, waitForRuntime };
