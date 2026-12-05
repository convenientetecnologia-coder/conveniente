'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'worker.js'),'utf8');
const begin=source.indexOf('      const ctrl = ctrlExisting || null;'),end=source.indexOf('      // Reconciliador:',begin);
assert.ok(begin>0&&end>begin);
const nurse=source.slice(begin,end);
async function tick(ctrl){
 let initialized=0,fallback=false;const context={ctrlExisting:ctrl,want:{active:true},nome:'fixture',autoMode:{},Promise,
  isLiveBrowserCtrl:c=>!!c?.browser?.isConnected(),
  require:name=>{assert.equal(name,'./accountSecurityGate');return {fromFlags:()=>null}},readAccountFlags:async()=>({}),
  scheduleTerminalBrowserClose:()=>assert.fail('healthy fixture marked terminal'),isProfileOpening:()=>false,proxyOpeningCoordinator:{running:new Set()},isRobeBusy:()=>false,
  startVirtusByEngine:()=>{initialized++;return Promise.resolve('runner')},appendIssueNurseDebounced:async()=>{},logger:{error(){}},onFallback:()=>{fallback=true}};
 await vm.runInNewContext('(async()=>{for(const once of [1]){'+nurse+'onFallback()}})()',context);
 await new Promise(setImmediate);return {initialized,fallback};
}
test('disconnected browser with a permanently closed proxy session reaches normal reopening without retrying that session',async()=>{
 const ctrl={browser:{isConnected:()=>false,__ctVirtusProxy:{turn:{closed:true}}}};
 assert.deepEqual(await tick(ctrl),{initialized:0,fallback:true});
});
test('live browser waits for authoritative transport recovery and initializes once the same turn is recovered',async()=>{
 const ctrl={browser:{isConnected:()=>true,__ctVirtusProxy:{turn:{closed:true}}}};
 assert.deepEqual(await tick(ctrl),{initialized:0,fallback:false});
 ctrl.browser.__ctVirtusProxy.turn.closed=false;
 assert.deepEqual(await tick(ctrl),{initialized:1,fallback:false});
});
test('an existing healthy runtime is preserved without another startup or browser reopen',async()=>{
 const ctrl={virtus:{stop(){}},browser:{isConnected:()=>true,__ctVirtusProxy:{turn:{closed:false}}}};
 assert.deepEqual(await tick(ctrl),{initialized:0,fallback:false});
});
