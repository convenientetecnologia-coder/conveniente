'use strict';
const retry = require('./stockProvisionRetry');
const labels = {
  recaptcha_error: 'reCAPTCHA erro',
  awaiting_new_password: 'Aguardando nova senha',
  two_factor: 'Login: autenticação em duas etapas',
  queued: 'Login: na fila', waiting_proxy: 'Login: aguardando proxy', cookies: 'Login: cookies',
  continue: 'Login: continuar', continue_loading: 'Login: carregando após continuar', password: 'Login: senha', credentials: 'Login: e-mail e senha',
  verifying: 'Login: aguardando confirmação de entrada', welcome_loading: 'Login: concluindo boas-vindas', technical_wait: 'Login: falha técnica',
  confirmation_limit: 'Login: sem confirmação após o último envio', attempt_limit: 'Login: limite de tentativas atingido',
  whatsapp_confirmation: 'Confirmar WhatsApp', other_device: 'Login: confirmação em outro aparelho',
  authenticator_unavailable: 'Login: autenticador indisponível para esta conta',
  password_rejected: 'Login: senha rejeitada', credentials_rejected: 'Login: dados rejeitados',
  missing_credentials: 'Login: dados ausentes', incomplete: 'Login: tentativa não concluída',
  security_review: 'Conta: verificação de segurança pendente', device_confirmation: 'Conta: desbloqueio em outro dispositivo'
};
function evolve(previous, event, now = Date.now()) {
  const state = { ...(event.stage === 'queued' ? {} : previous || {}), version: 1, at: now };
  if (event.entry && ['continue', 'password', 'credentials', 'cookies'].includes(event.entry)) state.entry = state.entry || event.entry;
  if (event.stage) state.stage = event.stage;
  if (event.cookiesAttempted) state.cookiesAttempted = true;
  if (event.cookiesInjected) state.cookiesInjected = true;
  if (event.cookieAttempts) state.cookieAttempts = event.cookieAttempts;
  if (event.cookiesRejected && state.cookieAttempts>=3) state.cookiesRejected = true;
  if (event.credentialRejected) state.credentialRejections=(Number(state.credentialRejections)||0)+1;
  if (event.cookiesRefreshed) {state.cookiesRejected=false;state.cookiesRestored=true;state.cookiesRefreshedAt=now;}
  if (typeof event.cookiesRestored === 'boolean') state.cookiesRestored = event.cookiesRestored;
  if (event.submitted) { state.credentialsSubmitted = true; state.submittedAt = now; }
  if (event.twoFactorAttempted) state.twoFactorAttempted = true;
  if (event.twoFactorCodeSubmitted) state.twoFactorCodeSubmittedAt = now;
  if (event.twoFactorVerified) state.twoFactorVerifiedAt = now;
  if (event.error) {
    state.error = String(event.error).slice(0, 240);
    state.stage = require('./recaptchaFailure').is(event.error)?'recaptcha_error':event.error==='account_security:device_unlock_required'?'device_confirmation':retry.isTransient(event.error) ? 'technical_wait' : ['password_rejected', 'credentials_rejected', 'missing_credentials'].includes(event.error) ? event.error : 'incomplete';
  }
  if (event.verified) { state.stage = 'verified'; state.verifiedAt = now; delete state.error; }
  return state;
}
function summarize(profile) {
  const p = profile || {}, reason = String(p.loginReason || '').toLowerCase();
  if(p.passwordChangeRequired)return {key:'awaiting_new_password',label:labels.awaiting_new_password,cls:'warn',at:p.passwordChangeRequiredAt||null,error:null};
  if((p.recaptchaError===true||require('./recaptchaFailure').is(p.loginFlow?.error)||p.provisioningResult?.reason==='recaptcha_error')&&!['banned','marketplaceDisabled','idVirtus','identityRequired','identitySubmitted','whatsappConfirm','accountCodeEmail','accountCodePhone','accountCodeWhatsapp'].some(k=>p[k]===true))return {key:'recaptcha_error',label:labels.recaptcha_error,cls:'bad',error:p.recaptchaErrorReason||p.provisioningResult?.cause||p.loginFlow?.error||'recaptcha_error',at:p.recaptchaErrorAt||p.loginFlow?.at||p.provisioningResult?.at||null};
  if (p.accountCodeEmail || p.accountCodePhone || p.accountCodeWhatsapp || p.whatsappConfirm || p.banned || p.captchaCheckpoint || p.marketplaceDisabled || p.idVirtus || p.identityRequired || p.identitySubmitted || /captcha|checkpoint|identity|consent|hacked_review|password_reset/.test(reason)&&p.loginFlow?.error!=='account_security:device_unlock_required') return null;
  if(p.loginRequired&&require('./accountSecurityRecovery').isReason(reason))return {key:'security_review',label:labels.security_review,cls:'warn',at:p.lastLoginRequiredAt||null,error:null};
  const flow = p.loginFlow || {};
  const confirmedAt = Number(p.authenticatedAt || 0);
  const lastGateAt = Math.max(Number(flow.at || 0), Number(p.lastLoginRequiredAt || 0), Number(p.loginRemediateFailedAt || 0));
  if (!p.loginRequired && !p.loginRemediateFailed && confirmedAt > lastGateAt) return null;

  if (flow.stage === 'verified' && !p.loginRequired && !p.loginRemediateFailed) return null;
  let key = flow.stage;
  if (require('../public/login-device-review').applies(p)) key='other_device';
  if (key === 'incomplete') {
    if (flow.error === 'login_confirmation_limit_reached') key = 'confirmation_limit';
    else if (['other_device_approval_required','other_device_no_switch','other_device_no_app','other_device_no_continue'].includes(flow.error)) key = 'other_device';
    else if (flow.error === 'auth_app_no_secret') key = 'authenticator_unavailable';
    else if (['whatsapp_confirm','still_login_required:whatsapp_confirm'].includes(flow.error)) key = 'whatsapp_confirmation';
    else if (flow.error === 'login_attempt_budget' || (p.loginRemediateFailed && p.loginRemediateFailedReason === 'login_attempt_budget' && ['still_login_required:login_form','still_login_required:login_wall'].includes(flow.error))) key = 'attempt_limit';
  }
  if(key==='incomplete'&&retry.isTransient(flow.error))key='technical_wait';
  if (flow.error === 'configure_blocked_url_checkpoint') key = 'security_review';
  if (!labels[key]) {
    if (p.loginRemediateFailed) key = retry.isTransient(p.loginRemediateFailedReason) ? 'technical_wait' : 'incomplete';
    else if (/aymh|continuar|pre_screen/.test(reason)) key = 'continue';
    else if (reason === 'password_only') key = 'password';
    else if (/login_form|login_wall/.test(reason)) key = 'credentials';
    else if (require('./authenticatorLoginState').isReason(reason)) key = 'two_factor';
    else if (p.loginRequired) key = 'incomplete';
    else return null;
  }
  // Never infer a rejected password from an old generic failure flag.
  const label=flow.error==='login_post_submit_timeout' && key==='technical_wait' ? 'Login: tempo esgotado após enviar a senha' : flow.cookiesRejected&&flow.credentialRejections>=3&&['password_rejected','credentials_rejected'].includes(key)?'Login: cookies e dados de login rejeitados':labels[key];
  return { key, label, entry: flow.entry || null, error: flow.error || p.loginRemediateFailedReason || null,
    cls: ['technical_wait', 'incomplete', 'missing_credentials', 'password_rejected', 'credentials_rejected'].includes(key) ? 'bad' : 'warn',
    cookiesAttempted: flow.cookiesAttempted === true, cookiesRejected:flow.cookiesRejected===true, cookieAttempts:flow.cookieAttempts||0, credentialRejections:flow.credentialRejections||0, cookiesRefreshedAt:flow.cookiesRefreshedAt||null, credentialsSubmitted: flow.credentialsSubmitted === true, at: flow.at || null };
}
function authenticated(man, at = Date.now()) {
  if (!man?.loginFlow || Number(man.loginFlow.at || 0) > at) return man;
  return {...man, loginFlow:evolve(man.loginFlow,{verified:true},at)};
}
module.exports = { evolve, summarize, labels, authenticated };
