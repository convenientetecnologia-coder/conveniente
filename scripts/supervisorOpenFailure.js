'use strict';

// A denied opening has not tested the account's cookies or credentials.
// Some supervisor paths return `error` rather than `reason` (notably IPC).
function supervisorOpenFailure(response) {
  const reason = String(response?.reason || response?.error || 'unknown').slice(0, 240);
  return { reason, error: `supervisor_denied:${reason}` };
}

module.exports = { supervisorOpenFailure };
