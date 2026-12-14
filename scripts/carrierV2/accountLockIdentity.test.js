'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm');
const source=fs.readFileSync(require.resolve('./accountOperation'),'utf8');
test('a reused operation PID retires only with OS identity evidence and preserves its journal',()=>{
 for(const stale of [false,true])for(const code of [null,'EPERM']){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'operation-owner-')),file=path.join(dir,'op.json');
  try{
   const journal=JSON.stringify({phase:'active',operationId:'previous',sent:false});fs.writeFileSync(file,journal);fs.writeFileSync(file+'.lock',JSON.stringify({pid:632}));
   const lock=vm.runInNewContext(source.slice(source.indexOf('function lock(file)'),source.indexOf('\nasync function beginOnce'))+';lock',{fs,locks:new Set(),Error,JSON,Date,process:{pid:777,kill(){if(code)throw Object.assign(Error('denied'),{code})}},require:name=>name==='./retiredIndexLock'?{retired:()=>false}:name==='../processOwnershipEvidence'?{inspect:()=>({stale})}:{append(){}}});
   if(stale){const unlock=lock(file);assert.equal(JSON.parse(fs.readFileSync(file+'.lock')).pid,777);unlock();}
   else assert.throws(()=>lock(file),code?/owner_unreachable/:/operation_busy/);
   assert.equal(fs.readFileSync(file,'utf8'),journal);
  }finally{fs.rmSync(dir,{recursive:true,force:true})}
 }
});
