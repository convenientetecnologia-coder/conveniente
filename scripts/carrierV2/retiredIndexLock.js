'use strict';
const fs=require('node:fs'),path=require('node:path');
function proven(receipt,ownerPid,currentPid,journalAt){
 if(!Number.isInteger(ownerPid)||ownerPid<=0||ownerPid===currentPid||!Number.isFinite(journalAt)||journalAt<=0)return false;
 let expected=currentPid,later=Infinity;
 for(const step of [receipt,...(receipt?.previousIndexRestarts||[]).slice(0,32)]){
  if(step?.phase!=='index_restarted'||step.newIndexPid!==expected||!Number.isInteger(step.oldIndexPid)||step.oldIndexPid<=0||!(step.startedAt<later))return false;
  if(step.oldIndexPid===ownerPid)return step.startedAt>journalAt;
  expected=step.oldIndexPid;later=step.startedAt;
 }
 return false;
}
function retired(file,ownerPid){
 try{
  const receipt=JSON.parse(fs.readFileSync(path.join(path.dirname(path.dirname(file)),'restart_full_status.json'),'utf8'));
  const journal=JSON.parse(fs.readFileSync(file,'utf8'));
  return proven(receipt,ownerPid,process.pid,Number(journal.at));
 }catch{return false}
}
module.exports={proven,retired};
