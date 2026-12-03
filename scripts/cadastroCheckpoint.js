'use strict';
// URL-only checkpoints are routing hints. Wait for their actual security UI;
// never turn a loading screen into a captcha or a rejected password.
function ambiguous(scan) { return scan?.best?.reason === 'url_checkpoint'; }
async function settle({ scan, initial, assertHealthy = async () => {}, now = Date.now,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), maxMs = 90000 }) {
  let current = initial;
  const deadline = now() + maxMs;
  while (ambiguous(current) && now() < deadline) {
    await assertHealthy();
    await sleep(Math.min(1000, Math.max(0, deadline - now())));
    current = await scan();
  }
  return current;
}
module.exports = { ambiguous, settle };
