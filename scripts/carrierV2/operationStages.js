'use strict';
function begin(row,stage,now=Date.now()){
 if(!(['identity','renew','virtus'].includes(stage)||/^publish_(?:[2-9]|1\d|20)$/.test(stage))||row.type!=='publish')throw Error('cp2_invalid_account_stage');
 if(row.pendingStage===stage)return false;
 const publication=stage.match(/^publish_(\d+)$/);
 if(publication){
  if(row.stageResults?.[stage]?.state==='confirmed')return false;
  const index=Number(publication[1]),previous=index===2?'publish':`publish_${index-1}`;
  if(!(row.stageResults?.[previous]?.state==='confirmed'||index===2&&row.result==='confirmed'&&!row.stageResults?.publish))throw Error('cp2_previous_publication_unconfirmed');
 }
 // Sequential stages share transport, not their success/failure verdicts.
 // Preserve an earlier unknown stage and allow the next stage to do its work.
 row.stageResults=row.stageResults||{};
 if(row.result==='confirmed'&&!row.stageResults.publish)row.stageResults.publish={state:'confirmed',at:now};
 row.pendingStage=stage;row.stageResults[stage]={state:'unknown',at:now};row.result='unknown';return true;
}
function confirm(row,now=Date.now(),observedStage){
 if(observedStage&&row.pendingStage&&observedStage!==row.pendingStage)throw Error('cp2_stage_confirmation_mismatch');
 row.stageResults=row.stageResults||{};const stage=row.pendingStage||observedStage||row.type;
 row.stageResults[stage]={state:'confirmed',at:now};delete row.pendingStage;
 row.result=Object.values(row.stageResults).some(result=>result.state==='unknown')?'unknown':'confirmed';
}
module.exports={begin,confirm};
