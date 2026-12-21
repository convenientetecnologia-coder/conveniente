'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(require.resolve('./worker'),'utf8');
const start=source.indexOf('function __deltaCollectNumberCandidates('),end=source.indexOf('function __deltaExtractDeltaNewMessageEvents(',start);
const NOW=Date.parse('2026-12-21T13:00:00-03:00'),H=3600000;
const extract=vm.runInNewContext(source.slice(start,end)+';__deltaExtractBestTimestampMsFromNode',{
 Date:{now:()=>NOW},__deltaIsPlainObject:value=>!!value&&typeof value==='object'&&!Array.isArray(value)
});
test('returning customer uses the current message time rather than old conversation creation',()=>{
 const current=NOW-60000,old=NOW-10*24*H;
 for(const node of [[old,current],{conversation_created_at:old,message:{timestamp_ms:String(current)}}]){
  const timestamp=extract(node);assert.equal(timestamp,current);assert(timestamp>=NOW-12*H);
 }
});
test('old-only sync remains outside twelve hours and missing timestamps are never replaced by now',()=>{
 const old=NOW-13*H;assert.equal(extract([old]),old);assert(extract([old])<NOW-12*H);
 assert.equal(extract(['1696104095507987','mid.example',0,null]),0);
});
test('selects the newest valid candidate before rejecting impossible future timestamps',()=>{
 assert.equal(extract([NOW-90000,NOW-30000,NOW+24*H,'1696104095507987']),NOW-30000);
 assert.equal(extract([NOW+24*H]),0);assert.equal(extract([NOW-12*H]),NOW-12*H);
});
test('reverse history batches keep timestamps scoped to each individual message operation',()=>{
 const operations=[[1,'upsertMessage','new',NOW-24*H,NOW-2000],[1,'upsertMessage','old',NOW-20*H]];
 assert.deepEqual(operations.map(extract),[NOW-2000,NOW-20*H]);
});
