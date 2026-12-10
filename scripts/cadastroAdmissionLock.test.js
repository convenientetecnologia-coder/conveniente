'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{owner,ensure}=require('./cadastroAdmissionLock');
test('retry attempts on the same host never share a reentrant owner token',()=>{const values=Array.from({length:100},owner);assert.equal(new Set(values).size,100);assert.ok(values.every(v=>v.startsWith('stock_provision:cadastro_retry:')))});
test('after a long proxy wait only the same owner is refreshed; another operation is preserved',()=>{
 let current={active:false,lock:null},calls=0;
 const lock={get:()=>current,ownerMatchesOperator:(l,o)=>l.owner===o,tryAcquire:args=>{calls++;assert.equal(args.ttlMs,1200000);current={active:true,lock:{owner:args.owner}};return {ok:true}}};
 const token=owner();assert.equal(ensure(lock,token).ok,true);assert.equal(ensure(lock,token).ok,true);assert.equal(ensure(lock,owner()).ok,false);assert.equal(current.lock.owner,token);assert.equal(calls,2);
});
