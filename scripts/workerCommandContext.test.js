'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),vm=require('vm');
const source=fs.readFileSync(require.resolve('./worker'),'utf8');
const a=source.indexOf('async function handleWorkerCommand('),b=source.indexOf('\ntry {',a);
test('IPC dispatch preserves the cadastro writer context and does not leak it to unrelated commands',async()=>{
 const state=require('./accountProvisioningState'),replies=[];let writes=0,verified=false;
 const handlers={
  async configure(){
   if(!state.cadastroIsWriting()){
    const bound=this&&typeof this.configure==='function'?this.configure.bind(this):null;
    if(bound)return state.runAsCadastro(()=>bound());
   }
   if(!state.mayWriteCadastroMark(state.cadastroIsWriting(),true))return {ok:false,error:'cadastro_mark_refused'};
   writes++;await new Promise(setImmediate);verified=state.cadastroIsWriting();return {ok:true};
  },
  async inspect(){return {writing:state.cadastroIsWriting(),owner:this===handlers}}
 };
 const run=vm.runInNewContext(source.slice(a,b)+';handleWorkerCommand',{handlers,sendReply:(id,result)=>replies.push({id,result}),logger:{warn(){},error(){}}});
 await Promise.all([run({type:'configure',msgId:'login',payload:{}}),run({type:'inspect',msgId:'read',payload:{}})]);
 assert.equal(writes,1);assert.equal(verified,true);assert.equal(replies.find(x=>x.id==='login').result.ok,true);
 assert.equal(replies.find(x=>x.id==='read').result.writing,false);assert.equal(replies.find(x=>x.id==='read').result.owner,true);
 assert.equal(state.cadastroIsWriting(),false);
});
test('command errors still reply exactly once and never escape the dispatcher',async()=>{
 const replies=[],handlers={fail(){assert.equal(this,handlers);throw Error('fixture_failure')}};
 const run=vm.runInNewContext(source.slice(a,b)+';handleWorkerCommand',{handlers,sendReply:(id,result)=>replies.push({id,result}),logger:{warn(){},error(){}}});
 await run({type:'fail',msgId:'fail',payload:{}});assert.equal(replies.length,1);assert.equal(replies[0].result.error,'fixture_failure');
});
