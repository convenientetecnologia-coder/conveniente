'use strict';

function isReason(reason) {
  return /two[_ ]factor|two[_ ]step|\b2fa\b|auth_app/.test(String(reason || '').toLowerCase());
}

function requireLogin(man, at = Date.now()) {
  man = man || {};
  const flags = man.accountFlags = man.accountFlags || {};
  const legacy = flags.twoFactor === true;
  if (legacy) {
    man.authenticatorRecovery = { legacyAt: flags.twoFactorAt || null, migratedAt: at };
    if (isReason(flags.loginRemediateFailedReason)) {
      for (const key of Object.keys(flags)) if (key.startsWith('loginRemediateFailed')) delete flags[key];
    }
  }
  for (const key of Object.keys(flags)) if (key.startsWith('twoFactor')) delete flags[key];
  flags.loginRequired = true;
  flags.loginReason = 'two_factor';
  flags.loginSource = 'authenticator_login';
  if (!flags.lastLoginRequiredAt || legacy) flags.lastLoginRequiredAt = at;
  if (legacy || !man.loginFlow || man.loginFlow.stage === 'verified') {
    man.loginFlow = require('./loginFlowState').evolve(man.loginFlow, { stage: 'two_factor' }, at);
  }
  return man;
}

function legacyEligible(want, man) {
  if (!want || want.humanHold || want.provisioningPending || want.authenticatorRecoveryVersion >= 1) return false;
  const flags = man?.accountFlags || {};
  const legacy = flags.twoFactor === true || !!man?.authenticatorRecovery?.migratedAt || isReason(want.provisioningResult?.reason) || isReason(want.provisioningResult?.error);
  if (!legacy || require('./accountSecurityGate').fromFlags({ ...flags, twoFactor: false })) return false;
  if (Number(flags.loginAttemptCount || 0) >= 3) return false;
  return !!String(man.login || man.email || man.user || man.username || '').trim() && !!String(man.password || man.pass || '').trim();
}

async function recoverLegacy({ snapshot, read, write, update, allow = () => true, audit = () => {}, now = Date.now }) {
  const recovered = [];
  for (const [nome, want] of Object.entries(snapshot?.perfis || {})) {
    if (!allow(nome)) continue;
    const man = await read(nome);
    if (!legacyEligible(want, man)) continue;
    await write(nome, current => current?.accountFlags?.twoFactor ? requireLogin(current, now()) : current);
    let changed = false;
    await update(d => {
      const current = d.perfis?.[nome];
      if (!legacyEligible(current, man) || JSON.stringify(current.provisioningResult) !== JSON.stringify(want.provisioningResult)) return d;
      const { provisioningResult, ...keep } = current;
      d.perfis[nome] = { ...keep, active: false, virtus: 'off', provisioningPending: true, provisioningAttempts: 0,
        provisioningNextAt: now(), authenticatorRecoveryVersion: 1, authenticatorPreviousResult: provisioningResult || null };
      changed = true;
      return d;
    });
    if (changed) { recovered.push(nome); audit({ ts: now(), event: 'authenticator_legacy_requeued', nome }); }
  }
  return recovered;
}

module.exports = { isReason, requireLogin, legacyEligible, recoverLegacy };
