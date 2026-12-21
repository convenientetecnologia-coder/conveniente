'use strict';
const evidenceModule = require('./robePublishEvidence');
async function open({ nome, browser, purpose = 'publish', batchSize = 1, onEvent = () => {}, sleep = ms => new Promise(r => setTimeout(r, ms)), clock = Date.now }) {
  const session = browser.__ctUnifiedDirect;
  if (!session || session.nome !== nome || browser.__ctVirtusProxy) throw Error('account_direct_session_missing');
  const release = await session.ui.acquireWork();
  const previous = { flow: browser.__ctIsolatedFlow, rail: browser.__ctRobeRail, robe: browser._robeActiveFor };
  let page, evidence, destroyed = false, activePurpose = purpose, inStage = false, clicked = false, lastConfirmed = 0;
  const event = row => { try { onEvent({ nome, ...row }); } catch {} };
  try {
    page = await session.primaryPage();
    const api = {
      browser, purpose, proxyRequired: false, direct: true, primaryWorkPage: page, workPage: page,
      operationSnapshot: () => ({ healthy: !destroyed && browser.isConnected(), batchSize }),
      async withStage(kind, action) {
        if (destroyed || inStage) throw Error('account_direct_stage_busy');
        inStage = true; const old = browser.__ctIsolatedFlow;
        activePurpose = kind; evidence?.cleanup(); evidence = null;
        browser.__ctIsolatedFlow = { kind, proxyRequired: false, rail: api, sharedNative: true };
        try { return await action(); }
        finally { evidence?.cleanup(); evidence = null; activePurpose = purpose; browser.__ctIsolatedFlow = old; inStage = false; }
      },
      beginPublication(index) {
        if (destroyed || inStage || !Number.isSafeInteger(index) || index < 1 || index > batchSize || index !== lastConfirmed + 1) throw Error('account_batch_stage_invalid');
        evidence?.cleanup(); evidence = null; clicked = false;
      },
      async armAndProve(target) {
        if (destroyed || target !== page || page.isClosed() || !browser.isConnected()) throw Error('account_direct_page_unavailable');
        await require('./accountSecurityGate').assertAllowed(page, nome);
        await require('./workAuthentication').assertAuthenticated(page, nome);
        if (!evidence && ['publish', 'renew'].includes(activePurpose)) evidence = evidenceModule.watch(page, { operation: activePurpose });
        return { ok: true, provider: 'direct', nativeProfile: true };
      },
      async markPublishClick() { clicked = true; evidence?.arm(); },
      async waitPublishTransport() {
        const deadline = clock() + 30000;
        let state = evidence?.snapshot() || {};
        while (clock() < deadline && (!state.finished || state.bodyPending) && !state.failed) {
          await sleep(100); state = evidence?.snapshot() || {};
        }
        const confirmed = activePurpose === 'renew' ? state.operationConfirmed : state.creationConfirmed;
        return { ...state, ok: clicked && state.transportOk === true && confirmed === true, provider: 'direct', purpose: activePurpose };
      },
      async confirmPublication() { lastConfirmed++; },
      async checkVirtus() { return { ok: true, skipped: true, reason: 'continuous_capture_shared_page' }; },
      async markIdentityStart() {}, async confirmIdentity() {},
      async backToDirect() {}, async releaseProxy() {},
      async destroy() {
        if (destroyed) return; destroyed = true; evidence?.cleanup();
        require('./interactionBudget').clearPageDeadline(page);
        // A safe boundary: the completed/aborted form no longer owns the page.
        // Keep the Chrome and principal tab; the Virtus can now use them.
        try { await release(); }
        finally {
          browser.__ctIsolatedFlow = previous.flow; browser.__ctRobeRail = previous.rail;
          if (previous.robe === undefined) delete browser._robeActiveFor; else browser._robeActiveFor = previous.robe;
          event({ step: 'account_direct_work_done', purpose, keptChrome: true, keptMainTab: true });
        }
      }
    };
    browser.__ctRobeRail = api; browser._robeActiveFor = nome;
    browser.__ctIsolatedFlow = { kind: purpose, proxyRequired: false, rail: api, sharedNative: true };
    event({ step: 'account_direct_work_open', purpose, pid: browser.process?.()?.pid || null, cookiesInjected: 0 });
    return api;
  } catch (error) { await release(); throw error; }
}
module.exports = { open };
