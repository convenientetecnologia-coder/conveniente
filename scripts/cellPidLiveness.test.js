'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(require.resolve('./cellLifecycle'),'utf8'),a=source.indexOf('function pidExistsOnSystem('),b=source.indexOf('function invalidatePidCaches()',a);
test('frequent PID liveness checks never spawn tasklist and retain the Windows access-denied liveness behavior',()=>{
 let scans=0;const alive=new Set([120,121]);
 const check=vm.runInNewContext(source.slice(a,b)+'\npidExistsOnSystem',{Number,String,cellRegistry:{pidAlive:pid=>alive.has(pid)},silentExec(){scans++;return ''}});
 for(let i=0;i<20;i++){assert.equal(check(120),true);assert.equal(check(121),true);assert.equal(check(122),false)}
 assert.equal(check(4),false);assert.equal(check(null),false);assert.equal(scans,0);
});
test('the shared fast Windows probe distinguishes inaccessible live PIDs from a process that exited',()=>{
 const text=fs.readFileSync(require.resolve('./cellRegistry'),'utf8'),start=text.indexOf('function pidAlive('),end=text.indexOf('// Um netstat',start);
 let code=null;const check=vm.runInNewContext(text.slice(start,end)+'\npidAlive',{Number,String,process:{kill(){if(code)throw Object.assign(Error(code),{code})}}});
 assert.equal(check(120),true);for(code of ['EPERM','EACCES'])assert.equal(check(120),true);code='ESRCH';assert.equal(check(120),false);
});
