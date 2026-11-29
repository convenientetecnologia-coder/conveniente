'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),ledger=require('./virtusDeliveryLedger');
test('canceling a staged reply releases account barrier and never creates a Facebook confirmation or retries it',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'final-cancel-ledger-'));
 try{
  const rec={nome:'account',id:'md_ia:1:'+Date.now(),thread_key:'thread',texto_resposta:'Which items?',issued_at:Date.now()};
  ledger.stage(rec,{root});assert.equal(ledger.accountBlocked('account',{root}),true);
  const result=ledger.cancel({account:'account',id:rec.id,root});assert.equal(result.state,'canceled');assert.equal(result.deliveryOutcome,'not_started');assert.equal(result.evidence,undefined);
  assert.equal(ledger.accountBlocked('account',{root}),false);assert.deepEqual(ledger.listDue({root,now:Date.now()+1000000}),[]);
  assert.throws(()=>ledger.prepareRetry({account:'account',id:rec.id,thread:'thread',text:'Which items?',root}),/canceled/);
  ledger.defer(rec,'late_transport_failure',{root});assert.equal(ledger.read('account',rec.id,{root}).state,'canceled');
 }finally{fs.rmSync(root,{recursive:true,force:true})}
});
test('canceling an uncertain inactive attempt preserves unknown outcome and a confirmed send remains confirmed',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'final-uncertain-ledger-'));
 try{
  const row=ledger.begin({account:'account',id:'id',thread:'thread',text:'text',root});ledger.markUncertain(row,{root});
  const out=ledger.cancel({account:'account',id:'id',root});assert.equal(out.deliveryOutcome,'unknown');assert.equal(out.state,'canceled');assert.equal(out.evidence,undefined);
  const proof={source:'facebook_server_event',account:'account',thread:'thread',clientMessageId:'id',attemptId:row.attemptId,contentHash:row.contentHash,messageId:'real-server-message',messageAt:Date.now()};
  ledger.confirm(row,proof,{root});assert.equal(ledger.cancel({account:'account',id:'id',root}).state,'confirmed');
 }finally{fs.rmSync(root,{recursive:true,force:true})}
});
