'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),q=require('./edgeReplyQueue');
test('one hour uses original command time even after many retries',()=>{
 const now=1797889000000,old=now-3600001;
 assert(q.expired({id:'retry',client_message_id:'md_ia_delta:1:'+old,ts:now},now));
 assert(!q.expired({id:'reply',issued_at:now-3600000,ts:now},now));
 assert(q.expired({id:'retry',first_queued_at:old,ts:now},now));
});
test('compaction keeps fresh jobs once and removes only expired/receipted jobs',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'reply-clean-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const file=path.join(root,'outbox'),cursorFile=path.join(root,'cursor'),now=1797889000000,base={type:'delta_reply',nome:'a',thread_key:'123',texto_resposta:'fixture'};
 const rows=[{...base,id:'old',ts:now-3600001},...Array.from({length:120},(_,i)=>({...base,id:'copy:'+i,client_message_id:'same',ts:now-2000})),{...base,id:'done',ts:now-1000}];
 fs.writeFileSync(file,rows.map(r=>JSON.stringify(r)+'\n').join(''));fs.writeFileSync(cursorFile,'{"offset":0}');
 const expired=[],r=q.compact({file,cursorFile,now,isDone:r=>r.id==='done',onExpired:r=>expired.push(r.id)});
 assert.equal(r.duplicates,119);assert.equal(r.expired,1);assert.equal(r.delivered,1);assert.equal(r.remaining,1);assert.deepEqual(expired,['old']);
 assert.equal(JSON.parse(fs.readFileSync(file,'utf8')).client_message_id,'same');assert.equal(JSON.parse(fs.readFileSync(cursorFile)).offset,0);
});
test('partial records are preserved byte for byte',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'reply-partial-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const file=path.join(root,'outbox'),cursorFile=path.join(root,'cursor');fs.writeFileSync(file,'{"partial"');fs.writeFileSync(cursorFile,'{"offset":0}');
 assert.equal(q.compact({file,cursorFile}).reason,'partial_record');assert.equal(fs.readFileSync(file,'utf8'),'{"partial"');
});
test('a logical ID collision is rejected before changing either file',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'reply-conflict-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const file=path.join(root,'outbox'),cursorFile=path.join(root,'cursor'),base={type:'delta_reply',nome:'a',id:'x',thread_key:'123',texto_resposta:'one',ts:Date.now()};
 const raw=[base,{...base,texto_resposta:'two'}].map(r=>JSON.stringify(r)+'\n').join('');fs.writeFileSync(file,raw);fs.writeFileSync(cursorFile,'{"offset":0}');
 assert.throws(()=>q.compact({file,cursorFile}),/identity_conflict/);assert.equal(fs.readFileSync(file,'utf8'),raw);assert.equal(fs.readFileSync(cursorFile,'utf8'),'{"offset":0}');
});
test('consumed historical bytes are not resurrected during compaction',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'reply-cursor-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const file=path.join(root,'outbox'),cursorFile=path.join(root,'cursor'),base={type:'delta_reply',nome:'a',thread_key:'123',texto_resposta:'one',ts:Date.now()};
 const first=JSON.stringify({...base,id:'already-consumed'})+'\n';fs.writeFileSync(file,first+JSON.stringify({...base,id:'pending'})+'\n');fs.writeFileSync(cursorFile,JSON.stringify({offset:Buffer.byteLength(first)}));
 const r=q.compact({file,cursorFile});assert.equal(r.remaining,1);assert.equal(JSON.parse(fs.readFileSync(file,'utf8')).id,'pending');
});

