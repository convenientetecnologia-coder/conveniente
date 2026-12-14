'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
test('collector paths belong to the account rather than its worker shard or environment override',()=>{
 const source=fs.readFileSync(require.resolve('./deltaCityCollector'),'utf8'),start=source.indexOf('function resolveCityCollectorUserDataDir('),end=source.indexOf('\nasync function createCollectorRuntime',start);
 for(const shard of ['0','1']){const resolve=vm.runInNewContext('('+source.slice(start,end)+')',{path,__dirname,process:{env:{IS_WORKER_CHILD:'1',WORKER_SHARD_INDEX:shard,VIRTUS_DELTA_CITY_COLLECTOR_USER_DATA_DIR:'C:/fixture-root'}}});
  assert.notEqual(resolve('account-a'),resolve('account-b'));assert.equal(resolve('account-a'),path.join('C:/fixture-root','account-a'));assert.throws(()=>resolve(''),/city_collector_account_required/);assert.throws(()=>resolve('../account-a'),/city_collector_account_required/);
 }
});
