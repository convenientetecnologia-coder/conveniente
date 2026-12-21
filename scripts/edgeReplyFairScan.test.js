'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
function fixture(records){
 let raw=records.map(r=>JSON.stringify({type:'delta_reply',ts:Date.now(),texto_resposta:'fixture',thread_key:'12345678901234',...r})).join('\n')+'\n',offset=0;
 const sent=[],deferred=[],inFlight=new Map(),noop=()=>{},ctx={Buffer,Date,Set,Map,Promise,setImmediate,require:()=>({settle:noop}),logger:{info:noop},
  fs:{existsSync:()=>true,statSync:()=>({size:Buffer.byteLength(raw)}),openSync:()=>1,fstatSync:()=>({size:Buffer.byteLength(raw)}),closeSync:noop,
   readSync:(_fd,buf,start,length,pos)=>Buffer.from(raw).copy(buf,start,pos,pos+length)},
  EDGE_DELTA_REPLY_OUTBOX_PATH:'fixture',__edgeDeltaReplyPumpScanInFlight:false,__edgeDeltaReplyAccountInFlight:inFlight,__EDGE_DELTA_REPLY_MAX_PARALLEL:32,__EDGE_OFFLINE_LOG_THROTTLE_MS:60000,
  __EDGE_OFFLINE_DEFER_PER_SCAN_CAP:16,__edgeOfflineLogAtByCmd:new Map(),__edgeDeltaReplyPumpBackoffMs:500,
  __edgeEnsureDeltaReplyOutboxDirsSync:noop,__edgeMaintainReplyOutboxSync:noop,__edgeClearStaleDeltaReplyAccountLocksSync:noop,__edgeClampDeltaReplyCursorToFileSizeSync:()=>({offset}),
  __edgeWriteDeltaReplyCursorSync:n=>{offset=n;},__edgeComputeCmdIdFallback:r=>r.id,__edgeHasAckSync:()=>false,__edgeIsStaleDeltaReplyJunkSync:()=>({junk:false}),
  __edgeTrackVirtusReplyPending:noop,__edgeClearDeferredOfflineCtThrottle:noop,__edgeClearOfflineLogThrottle:noop,__edgeWriteAckSync:noop,
  __edgeRequeueDeltaReplyRecordSync:(rec)=>{deferred.push(rec);raw+=JSON.stringify(rec)+'\n';},
  __edgeIncreaseDeltaReplyPumpBackoff:noop,__edgeScheduleDeltaReplyPumpRetry:noop,__edgeKickCtDeferredBrowserOffline:noop,__forensicEdgeEmit:noop,
  __edgePruneOfflineLogThrottle:noop,__edgeUsesProxyDelivery:()=>false,__edgeIsProfileRuntimeReadySync:n=>n!=='closed',__edgeIsProfileHumanHeldSync:n=>n==='human',
  __edgeDispatchDeltaReplySend:async(r)=>{sent.push(r);inFlight.delete(r.nome);}
 };
 const source=fs.readFileSync(require.resolve('../index'),'utf8'),a=source.indexOf('async function __edgeRunDeltaReplyPump()'),b=source.indexOf('// Barramento Universal de Comandos',a);
 const run=vm.runInNewContext(source.slice(a,b)+';__edgeRunDeltaReplyPump',ctx);
 return {run,sent,deferred,get offset(){return offset;},get bytes(){return Buffer.byteLength(raw);}};
}
test('human and offline retry copies cannot block a ready reply from another account',async()=>{
 const rows=[];for(let i=0;i<40;i++)rows.push({id:'old:'+i,client_message_id:'same-logical-reply',nome:i%2?'human':'closed'});
 rows.push({id:'adriana',client_message_id:'adriana',nome:'ready'});
 const f=fixture(rows);await f.run();assert.equal(f.sent.length,1);assert.equal(f.sent[0].id,'adriana');
 assert.equal(f.deferred.length,2,'one logical retry per account, without multiplying aliases');
});
test('a future transport retry does not hold a newer account behind it',async()=>{
 const f=fixture([{id:'waiting',nome:'ready',not_before:Date.now()+60000},{id:'adriana',nome:'other'}]);await f.run();
 assert.equal(f.sent.length,1);assert.equal(f.sent[0].id,'adriana');assert.equal(f.deferred.length,1);
});
test('the reply scanner can dispatch to a scheduled rest without reopening paused accounts',()=>{
 const source=fs.readFileSync(require.resolve('../index'),'utf8');
 const start=source.indexOf('function __edgeIsProfileRuntimeReadySync('),end=source.indexOf('const __EDGE_DELTA_REPLY_MAX_AGE_MS',start);
 const wanted={active:true,virtus:'on'},profile={nome:'account',active:false,workStatus:'virtus_rest_scheduled',virtusSchedule:{lastCheckAt:1}};
 const run=vm.runInNewContext(source.slice(start,end)+';__edgeIsProfileRuntimeReadySync',{
  path:require('node:path'),__dirname,fileStore:{},__readJsonFileSafe:p=>p.endsWith('desired.json')?{perfis:{account:wanted}}:{perfis:[profile]},
  require:()=>({enabled:()=>true})
 });
 assert.equal(run('account'),true);
 wanted.humanHold=true;
 assert.equal(run('account'),false);
 wanted.humanHold=false;wanted.active=false;
 assert.equal(run('account'),false);
 wanted.active=true;profile.problem=true;
 assert.equal(run('account'),false);
});
module.exports={fixture};

