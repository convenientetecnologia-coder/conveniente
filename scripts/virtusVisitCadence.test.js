'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{VisitCadence}=require('./virtusVisitCadence');
test('hot revisit randomization spans one to three minutes from release, sampled once per turn',()=>{
 for(const [random,expected] of [[0,60000],[.5,120000],[1,180000]]){let now=1000000,calls=0;const c=new VisitCadence({clock:()=>now,random:()=>{calls++;return random}});c.released({engaged:true,policy:{hotIntervalMs:15000}});assert.equal(c.snapshot().remainingMs,expected);now+=10000;assert.equal(c.snapshot().remainingMs,expected-10000);assert.equal(calls,1);}
});
test('longer capacity policy is preserved and background thread reading does not inherit a cold fifteen-minute delay',()=>{
 let now=1000000;const c=new VisitCadence({clock:()=>now,random:()=>0});c.released({engaged:false,policy:{coldIntervalMs:900000}});assert.equal(c.snapshot().remainingMs,900000);assert.equal(c.snapshot().backgroundRemainingMs,60000);now+=60000;assert.equal(c.snapshot().backgroundRemainingMs,0);assert.equal(c.snapshot().remainingMs,840000);c.released({engaged:true,policy:{hotIntervalMs:240000}});assert.equal(c.snapshot().remainingMs,240000);
});
