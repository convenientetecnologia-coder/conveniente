'use strict';
// The lock still serializes provisioning itself. Its automation scope is
// narrower: authenticating one account must not pause unrelated accounts.
function blocksPrimary(snapshot,{nome='',operator=''}={}){
 if(!snapshot?.active||!snapshot.lock)return false;
 const lock=snapshot.lock,owner=String(lock.owner||'').trim();
 if(operator&&owner===String(operator).trim())return false;
 const kind=String(lock.meta?.kind||/^(login_remediate|configure|admin_configure):/i.exec(owner)?.[1]||'').trim().toLowerCase();
 if(kind==='stock_provision'||/^stock_provision:/i.test(owner))return false;
 if(['login_remediate','configure','admin_configure'].includes(kind)){
  const target=String(lock.meta?.nome||'').trim();
  // Registration/login locks never suspend unrelated accounts, including old
  // records whose target was not saved. Profile-action locks serialize the target.
  return !!target&&!!nome&&String(nome)===target;
 }
 return true;
}
module.exports={blocksPrimary};
