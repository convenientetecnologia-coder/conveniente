'use strict';
const context=new (require('node:async_hooks').AsyncLocalStorage)();
function mayNavigate(page){
 try{
  const b=page?.browser?.();
  if(page?.isClosed?.()||page?.__virtusDeltaReplyInFlight||page?.__virtusDeltaHumanHold)return false;
  if(b?.__ctAccountQuarantine?.until>Date.now()||b?.__ctVirtusNavigation?.active||b?.__ctRobeRail||b?.__ctIsolatedFlow||b?._robeActiveFor||b?._sendLock?.active||b?.__ctPlannedLifecycleClose)return false;
  const runner=b?.__ctVirtusRouteRunner;
  if(runner?.getQueueDepth?.()>0||runner?.getSweepBusy?.()?.busy||runner?.hasReplyPending?.())return false;
  return true;
 }catch{return false;}
}
function assertCurrent(page){if(context.getStore()===page&&!mayNavigate(page))throw Object.assign(Error('enforcer_work_yield'),{code:'enforcer_work_yield'});}
function run(page,action){return context.run(page,action);}
module.exports={mayNavigate,assertCurrent,run};
