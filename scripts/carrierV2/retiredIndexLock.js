'use strict';
const fs=require('node:fs'),path=require('node:path');
function proven(receipt,ownerPid,currentPid,journalAt){
 return receipt?.phase==='index_restarted'&&Number.isInteger(ownerPid)&&ownerPid>0&&ownerPid!==currentPid&&receipt.oldIndexPid===ownerPid&&receipt.newIndexPid===currentPid&&Number.isFinite(journalAt)&&journalAt>0&&receipt.startedAt>journalAt;
}
function retired(file,ownerPid){
 try{
  const receipt=JSON.parse(fs.readFileSync(path.join(path.dirname(path.dirname(file)),'restart_full_status.json'),'utf8'));
  const journal=JSON.parse(fs.readFileSync(file,'utf8'));
  return proven(receipt,ownerPid,process.pid,Number(journal.at));
 }catch{return false}
}
module.exports={proven,retired};
