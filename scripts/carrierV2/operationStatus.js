'use strict';
async function retired(client,row,signal){
 if(!['virtus','publish','identity','renew','provision'].includes(row.type)||!Number.isSafeInteger(row.operationSequence)||row.operationSequence<1)throw Error('operation_not_found');
 const proof=await client.request('/'+row.operationId+'/recovery-status',{accountId:row.nome,...(row.type==='virtus'?{intent:row.intent||'observe'}:{type:row.type,intent:''}),operationSequence:row.operationSequence},signal);
 if(proof.retired!==true||proof.operationId!==row.operationId||proof.state!=='expired'||!Number.isSafeInteger(proof.retiredThrough)||proof.retiredThrough<row.operationSequence)throw Error('cp2_retirement_unconfirmed');
 row.sequenceFloor=Math.max(row.sequenceFloor||0,proof.retiredThrough);
 return proof;
}
async function read(client,row,signal){try{return await client.request('/'+row.operationId,undefined,signal)}catch(error){if(error.message!=='operation_not_found')throw error;return retired(client,row,signal)}}
module.exports={read,retired};
