'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const state=require('./deltaFinalCollectState');
test('cancellation persists across reload and applies only to same account/thread and old replies',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'final-collect-')),file=path.join(dir,'state.json'),at=Date.now(),tk='123456789012345';
 try{state.mark('a',tk,at,file);assert.equal(state.blocked('a',tk,at-1,file),true);assert.equal(state.blocked('b',tk,at-1,file),false);assert.equal(state.blocked('a','999999999999999',at-1,file),false);assert.equal(state.blocked('a',tk,at+1,file),false);assert.equal(state.blocked('a',tk,null,file),true);assert.equal(state.issuedAt('md_ia_delta:1:'+at),at);assert.equal(require('./deltaFinalCollectState').blocked('a',tk,at,file),true);state.mark('a',tk,at-1000,file);assert.equal(state.blocked('a',tk,at,file),true)}finally{fs.rmSync(dir,{recursive:true,force:true})}
});
test('canonical capture keeps all messages including a four-message batch, deduplicates IDs and isolates other chats',()=>{
 const at=Date.now(),tk='123456789012345';
 for(let n=0;n<4;n++)state.capture('capture-test',tk,{text:'Detail '+n,at:at+n-1000,meta_message_id:'m'+n});
 state.capture('capture-test',tk,{text:'Detail 0',at:at-1000,meta_message_id:'m0'});
 assert.equal(state.messages('capture-test',tk,at-2000).length,4);assert.equal(state.messages('other',tk,at-2000).length,0);assert.equal(state.messages('capture-test',tk,at-999).length,3);
});
test('post-dispatch final acknowledgments carry a new issued timestamp and pass the existing cancellation gate',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'final-ack-')),file=path.join(dir,'state.json'),at=Date.now(),tk='123456789012345';
 try{state.mark('final-account',tk,at,file);const id=`md_final_ack:42:order-42:${at+1000}`;assert.equal(state.issuedAt(id),at+1000);assert.equal(state.blocked('final-account',tk,state.issuedAt(id),file),false);assert.equal(state.blocked('final-account',tk,state.issuedAt('md_ia_delta:42:'+at),file),true);}finally{fs.rmSync(dir,{recursive:true,force:true})}
});
