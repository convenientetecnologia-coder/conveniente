'use strict';

// Inspect the local persistent profile. Never import a cookie jar into Chrome.
// Slow rendering or transport uncertainty is not a rejected session.
async function run({ navigate, inspect, persist, assertHealthy = () => {}, onProgress = async () => {},
  now = Date.now, sleep = ms => new Promise(r => setTimeout(r, ms)), timeoutMs = 180000,
  loginGraceMs = 30000 }) {
  const read = async () => {
    assertHealthy();
    let state;
    try { state = await inspect(); }
    catch (error) {
      if (!/execution context was destroyed|cannot find.*context|context.*destroyed|inspected target navigated|attempted to use detached frame/i.test(String(error.message || error))) throw error;
      state = { ready: false };
    }
    assertHealthy(); return state;
  };
  const outcome = state => {
    if (state?.terminal) throw Error(state.terminal);
    if (!state?.ready) return null;
    if (state.authenticated) return { ok: true, in: true, existingSession: true };
    if (state.continueRequired) return { ok: false, in: false, loggedOut: true, reason: 'aymh_continue' };
    if (state.authenticationRequired) return { ok: false, in: false, authenticationRequired: true, reason: 'two_factor' };
    return null;
  };
  const save = async result => {
    if (!result.in) return result;
    assertHealthy(); const saved = await persist(); assertHealthy();
    if (saved?.ok !== true) throw Error('pc_session_save_unconfirmed:' + String(saved?.reason || saved?.error || 'unknown'));
    await onProgress({ stage: 'verifying', existingSession: result.existingSession === true, cookiesRestored: result.existingSession !== true });
    return result;
  };
  let result = outcome(await read());
  if (result) return save(result);

  assertHealthy(); await navigate(); assertHealthy();
  const began = now(), until = began + timeoutMs;
  let gateSince = null, loggedOut = false;
  while (now() < until) {
    const state = await read(); result = outcome(state);
    if (result) return save(result);
    if (state?.ready && state.loginGate) {
      if (gateSince === null) gateSince = now();
      if (now() - gateSince >= 2500 && now() - began >= loginGraceMs) { loggedOut = true; break; }
    } else gateSince = null;
    await sleep(Math.min(500, Math.max(0, until - now())));
  }
  if (!loggedOut) throw Error('cookie_session_unconfirmed');

  // Imported and previously saved jars are archival data, never authentication
  // input on the external machine. Its native profile owns the session.
  return { ok:false, in:false, loggedOut:true, reason:'native_credentials_required' };
}

module.exports = { run };
