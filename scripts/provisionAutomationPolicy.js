'use strict';
// The lock still serializes provisioning itself. Its automation scope is
// narrower: authenticating one account must not pause unrelated accounts.
function blocksPrimary(snapshot,{nome='',operator=''}={}){
 if(!snapshot?.active||!snapshot.lock)return false;
 const lock=snapshot.lock,owner=String(lock.owner||'').trim();
 if(operator&&owner===String(operator).trim())return false;
 const kind=String(lock.meta?.kind||'').trim().toLowerCase();
 if(kind==='stock_provision'||/^stock_provision:/i.test(owner))return false;
 if(['login_remediate','configure','admin_configure'].includes(kind)){
  const target=String(lock.meta?.nome||'').trim();
  // Empty nome asks whether the whole host must pause; per-account admission
  // below applies the target scope. Legacy locks without a target stay global.
  if(target)return !!nome&&String(nome)===target;
 }
 return true;
}
module.exports={blocksPrimary};
