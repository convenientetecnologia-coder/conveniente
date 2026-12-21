'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{create}=require('./virtusReplyPending');
function fixture(t){
 const base=path.resolve(os.tmpdir()),dir=fs.mkdtempSync(path.join(base,'virtus-pending-'));
 t.after(()=>{const target=path.resolve(dir);if(path.dirname(target)!==base||!path.basename(target).startsWith('virtus-pending-'))throw Error('test_cleanup_path_invalid');fs.rmSync(target,{recursive:true,force:true});});
 return path.join(dir,'pending.json');
}
test('durable pending replies survive worker restart without keeping response text',t=>{
 const file=fixture(t),writer=create({file});writer.mark({id:'reply:a1',nome:'a',client_message_id:'reply',texto_resposta:'secret text'});
 const restarted=create({file});assert.equal(restarted.hasPending('a'),true);assert.equal(restarted.hasPending('b'),false);
 assert.equal(fs.readFileSync(file,'utf8').includes('secret text'),false);
});
test('terminal receipt clears retry aliases but keeps other accounts and replies pending',t=>{
 const file=fixture(t),p=create({file});for(const id of ['reply','reply:a1'])p.mark({id,nome:'a',client_message_id:'reply'});
 p.mark({id:'another',nome:'a'});p.mark({id:'other-account',nome:'b'});p.settle('reply:a1');
 assert.deepEqual(JSON.parse(fs.readFileSync(file)).entries.map(r=>r.id),['another','other-account']);
 assert.equal(p.hasPending('a'),true);p.settle('another');assert.equal(p.hasPending('a'),false);assert.equal(p.hasPending('b'),true);
});
test('cross-process projection refreshes in at most 200ms and unreadable metadata blocks routes only',t=>{
 const file=fixture(t);let now=1000;const writer=create({file}),reader=create({file,clock:()=>now});
 assert.equal(reader.hasPending('a'),false);writer.mark({id:'one',nome:'a'});now+=200;assert.equal(reader.hasPending('a'),true);
 writer.settle('one');now+=200;assert.equal(reader.hasPending('a'),false);
 fs.writeFileSync(file,'broken');now+=200;assert.equal(reader.hasPending('a'),true);
});
test('duplicate enqueue cannot grow the projection indefinitely',t=>{
 const file=fixture(t),p=create({file});for(let n=0;n<100;n++)p.mark({id:'one',nome:'a'});
 assert.equal(JSON.parse(fs.readFileSync(file)).entries.length,1);p.settle('one');assert.equal(JSON.parse(fs.readFileSync(file)).entries.length,0);
});

test('real Edge enqueue and terminal ACK update scheduling metadata without changing send semantics',t=>{
 const vm=require('node:vm'),source=fs.readFileSync(require.resolve('../index'),'utf8'),p=create({file:fixture(t)}),appended=[];
 const start=source.indexOf('function __edgeEnqueueDeltaReplyToDiskSync('),end=source.indexOf('// Scanner do jsonl:',start);
 const enqueue=vm.runInNewContext(source.slice(start,end)+';__edgeEnqueueDeltaReplyToDiskSync',{
  __edgeEnsureDeltaReplyOutboxDirsSync(){},__edgeNormalizeThreadKeyCandidates:()=>[],__edgeUsesProxyDelivery:()=>false,
  __edgeTrackVirtusReplyPending:rec=>p.mark(rec),EDGE_DELTA_REPLY_OUTBOX_PATH:'fixture',fs:{appendFileSync:(_f,s)=>appended.push(JSON.parse(s))},Date
 });
 enqueue({id:'reply',nome:'a',thread_key:'thread',texto_resposta:'fixture'});assert.equal(p.hasPending('a'),true);assert.equal(appended.length,1);
 const a=source.indexOf('function __edgeWriteAckSync('),b=source.indexOf('function __edgeHasProfileInPerfisSync(',a);
 const ack=vm.runInNewContext(source.slice(a,b)+';__edgeWriteAckSync',{
  __edgeEnsureDeltaReplyOutboxDirsSync(){},__edgeAckFilePathForCmdId:()=> 'ack.json',fs:{writeFileSync(){},renameSync(){}},Date,
  __edgeIsDeltaReplyFinalSendStatus:state=>state==='send_ok',require:()=>p
 });
 assert.equal(ack('reply',{worker:{status:'reaction_pending'}}),true);assert.equal(p.hasPending('a'),true);
 assert.equal(ack('reply',{worker:{status:'send_ok'}}),true);assert.equal(p.hasPending('a'),false);
 enqueue({id:'cancel',nome:'a',thread_key:'thread',texto_resposta:'fixture'});
 assert.equal(ack('cancel',{status:'canceled_final_collect'}),true);assert.equal(p.hasPending('a'),false);
});

test('legacy long reaction waits are reassessed while unrelated backoff deadlines remain intact',()=>{
 const vm=require('node:vm'),source=fs.readFileSync(require.resolve('../index'),'utf8');
 const a=source.indexOf('        const legacyReactionWait ='),b=source.indexOf('        if (notBeforeMs > Date.now())',a);
 const run=vm.runInNewContext('(rec)=>{'+source.slice(a,b)+'return notBeforeMs;}');
 assert.equal(run({not_before:999999,last_retry_reason:'virtus_reaction_pending'}),0);
 assert.equal(run({not_before:999999,last_retry_reason:'routing_rotate_wait',last_retry_error:'virtus_reaction_pending'}),0);
 assert.equal(run({not_before:999999,last_retry_reason:'virtus_reaction_pending',reply_cadence_version:2}),0);
 assert.equal(run({not_before:999999,last_retry_reason:'routing_cool'}),999999);
});

test('a failed optional scheduling projection cannot stop reply delivery or spam logs',()=>{
 const vm=require('node:vm'),source=fs.readFileSync(require.resolve('../index'),'utf8');
 const a=source.indexOf('let __edgePendingProjectionWarnAt ='),b=source.indexOf('function __edgeReadDeltaReplyCursorSync(',a);let warnings=0;
 const track=vm.runInNewContext(source.slice(a,b)+';__edgeTrackVirtusReplyPending',{
  Date:{now:()=>100000},logger:{warn:()=>warnings++},require:()=>({mark(){throw Error('disk_error')}})
 });
 for(let n=0;n<100;n++)assert.doesNotThrow(()=>track({id:'test'}));assert.equal(warnings,1);
});
