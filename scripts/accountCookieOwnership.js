'use strict';
function assertJar(nome, manifest, cookies) {
  if (!nome || manifest?.nome && manifest.nome !== nome) throw Error('cookie_profile_owner_mismatch');
  const identities = [...new Set((cookies || []).filter(c => c?.name === 'c_user' && c.value).map(c => String(c.value)))];
  const expected = require('./cadastroIdentity').expected(manifest || {});
  if (identities.length > 1 || identities.length === 1 && expected && identities[0] !== expected) throw Error('cadastro_account_identity_mismatch');
  return identities.length === 1 && (cookies || []).some(c => c?.name === 'xs' && c.value);
}
module.exports = { assertJar };
