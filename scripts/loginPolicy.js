'use strict';

// Re-enable this switch to restore saved-cookie authentication.
// It does not control Chrome's current session or work-tab session sharing.
const COOKIE_LOGIN_ENABLED = false;
function cookieLoginEnabled() { return COOKIE_LOGIN_ENABLED; }
function authMode() { return cookieLoginEnabled() ? 'cookies_first' : 'password_first'; }
module.exports = { cookieLoginEnabled, authMode };
