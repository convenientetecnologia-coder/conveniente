'use strict';
const crypto=require('node:crypto');
function owner(){return 'stock_provision:cadastro_retry:'+process.pid+':'+crypto.randomUUID();}
function ensure(lock,operator){
 const current=lock.get();
 if(current.active&&!lock.ownerMatchesOperator(current.lock,operator))return {ok:false,error:'provision_lock_busy'};
 // Time spent waiting for CT admission must not consume the configuration's
 // host-lock budget. Refresh only this attempt, never another caller's lock.
 const result=lock.tryAcquire({owner:operator,ttlMs:20*60*1000,meta:{kind:'stock_provision'}});
 return result?.ok===true?result:{ok:false,error:'provision_lock_busy'};
}
module.exports={owner,ensure};
