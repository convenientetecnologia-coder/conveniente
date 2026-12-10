'use strict';

// A profile action may own the local lock while merely waiting for a chair.
// Yield that ungranted admission before joining the same lock; doing it inside
// the action would make the higher priority request wait behind its own cancel.
function create({lock,getProxy,cancelPending,skipPosting}) {
 return function run(nome,priority,action) {
  const proxy=getProxy(nome);
  if(proxy) {
   if(priority==='human') {
    skipPosting(nome);
    cancelPending(nome);
   }
   proxy.turn.cancelWaitingObservation();
  }
  return lock(nome,action);
 };
}
module.exports={create};
