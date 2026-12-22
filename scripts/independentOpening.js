'use strict';

// A profile lock is never deleted or stolen here. Only the owning browser can
// release it. Supervisor cooldowns are not new conflicts.
function launchReason(error) {
  // Emit a bounded code only. Chrome stderr can include local paths and command lines.
  const text=String(error?.code||'')+' '+String(error?.message||'');
  if (/already running|processsingleton|singletonlock|user data directory is already in use/i.test(text)) return 'profile_busy';
  if (/EACCES|EPERM|access (?:is )?denied/i.test(text)) return 'access_denied';
  if (/ENOENT|executable doesn't exist/i.test(text)) return 'executable_missing';
  if (/ENOSPC|disk full/i.test(text)) return 'storage_full';
  if (/ENOMEM|not enough memory/i.test(text)) return 'memory';
  if (/timed out|timeout/i.test(text)) return 'timeout';
  const exit=text.match(/\bcode:\s*(-?\d{1,10})\b/i);
  return exit?'exit_'+exit[1]:'unclassified';
}

function conflict(previous,error,now=Date.now()){
  if(!error)return null;
  const reason=/Browser não iniciou após 3 tentativas|\bchrome_launch_failed\b/i.test(error)?'chrome_launch_failed':String(error).match(/\baccount_profile_(?:in_use|lock_(?:unconfirmed|changed|contended)|chrome_exit_unconfirmed)\b/)?.[0];
  if(!reason)return /^supervisor_denied:cooldown|^already_opening$/.test(error)?previous:null;
  const attempts=(previous?.attempts||0)+1;
  return {reason,attempts,since:previous?.since||now,nextAt:now+Math.min(180,30*2**Math.min(3,attempts-1))*1000};
}
function observe({online,opening,retry,schedule},now=Date.now()){
  if(online)return {state:'ready',reason:'virtus_online'};
  if(opening)return {state:'waiting',reason:'opening'};
  if(retry)return {state:'deferred',reason:retry.reason};
  if(schedule?.phase==='rest'&&schedule.lastCheckAt>0&&schedule.nextOpenAt>now)
    return {state:'scheduled',reason:'virtus_rest_scheduled'};
  return {state:'waiting',reason:'awaiting_runtime'};
}
function nextReopenAt({online,want,restricted,schedule,fallback},now=Date.now()){
  if(online||restricted||!want?.active||want.virtus==='off'||want.humanHold||require('./manualHumanControl').requested(want))return null;
  if(schedule?.phase==='rest'&&schedule.lastCheckAt>0&&Number.isFinite(schedule.nextOpenAt)&&schedule.nextOpenAt>0)return schedule.nextOpenAt;
  return Number.isFinite(fallback)&&fallback>now?fallback:null;
}
// Upgrade only the exact legacy request observed before taking the desired-file
// mutex. A concurrent close, replacement request or human hold always wins.
function upgrade(d,owner,generation){
  const oa=d?._openAll;
  if(!oa?.active||oa.mode!=='mapped'||!/^open_all_map:/.test(owner)||oa.lockOwner!==owner||
     d._cellsStopped||Number(d._encerrarGen||0)!==generation||!Array.isArray(oa.queue))return false;
  for(const n of oa.queue){
    const w=d.perfis?.[n];
    if(w?.active&&!w.humanHold&&!w.provisioningPending&&!['failed','blocked'].includes(w.provisioningResult?.state))w.virtus='on';
  }
  Object.assign(oa,{mode:'direct_independent',independent:true,progress:{}});
  return true;
}
function summary(profiles,now=Date.now()){
  const s={virtus:0,robe:0,both:0,starting:0,stopped:0,otherActive:0,rest:0,retry:0,opening:0,otherClosed:0};
  for(const p of profiles){
    if(!p?.active){
      if(p?.openingNow)s.opening++;
      else if(p?.profileRetry)s.retry++;
      else if(p?.workStatus==='virtus_rest_scheduled'&&p.virtusSchedule?.lastCheckAt>0&&p.virtusSchedule.nextOpenAt>now)s.rest++;
      else s.otherClosed++;
    }else if(p.robeEmExecucao&&p.virtusOnline)s.both++;
    else if(p.robeEmExecucao)s.robe++;
    else if(p.virtusOnline)s.virtus++;
    else if(p.openingNow||p.workStatus==='configuring'||p.workStatus==='opening_batch')s.starting++;
    else if(p.workStatus==='automation_stopped')s.stopped++;
    else s.otherActive++;
  }
  return s;
}
module.exports={conflict,observe,upgrade,summary,launchReason,nextReopenAt};
