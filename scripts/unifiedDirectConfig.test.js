'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),Module=require('node:module');
function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'unified-direct-config-'));
 t.after(()=>{assert(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep));fs.rmSync(root,{recursive:true,force:true});});
 const load=()=>{const file=path.join(root,'scripts/serverConfig.js'),m=new Module(file,module);m.filename=file;m.paths=module.paths;m.require=n=>n.startsWith('.')?require(path.resolve(__dirname,n)):require(n);m._compile(fs.readFileSync(path.join(__dirname,'serverConfig.js'),'utf8'),file);return m.exports;};
 return {load};
}
test('real config writer preserves editable session settings across restart and unrelated updates',t=>{
 const f=fixture(t),c=f.load();
 const change={enabled:true,peakEnabled:true,peakWindows:[{start:'08:00',end:'12:00'}],beforeRobeRestMinMinutes:25,
  restBeforeRobe:false,restAfterRobe:true,afterRobeOpenMinMinutes:0,afterRobeOpenMaxMinutes:5,nightEnabled:true};
 const result=c.writeServerConfigAtomic({payload:{cadastro:{proxyEnabled:false},virtus:{proxyEnabled:false,sessionRhythm:change},robe:{publishWithProxy:false,cooldownMinMinutes:150,cooldownMaxMinutes:300,postsPerBatchMin:3,postsPerBatchMax:10},dailyWindow:{enabled:false,executionMode:'always_on_24h'}}});
 assert.equal(result.ok,true,JSON.stringify(result));
 assert.equal(f.load().writeServerConfigAtomic({payload:{robe:{postsPerBatchMin:4}}}).ok,true);
 const saved=f.load().readServerConfigEffective();assert.equal(saved.virtus.sessionRhythm.enabled,true);assert.equal(saved.virtus.sessionRhythm.beforeRobeRestMinMinutes,25);
 assert.deepEqual(saved.virtus.sessionRhythm.peakWindows,change.peakWindows);assert.equal(saved.virtus.sessionRhythm.nightEnabled,true);
 assert.equal(saved.virtus.sessionRhythm.restAfterRobe,true);assert.equal(saved.virtus.sessionRhythm.afterRobeOpenMinMinutes,0);
 assert.equal(saved.robe.cooldownMaxMinutes,300);assert.equal(saved.robe.postsPerBatchMax,10);
 const before=fs.readFileSync(c.CONFIG_PATH,'utf8');
 for(const payload of [{virtus:{sessionRhythm:{openMinMinutes:0}}},{virtus:{proxyEnabled:true}},{cadastro:{proxyEnabled:true}},{robe:{publishWithProxy:true}},{dailyWindow:{enabled:true}}]){
  assert.equal(c.writeServerConfigAtomic({payload}).ok,false,JSON.stringify(payload));assert.equal(fs.readFileSync(c.CONFIG_PATH,'utf8'),before);
 }
});
test('disabled unified mode leaves the existing independent proxy configurations intact',t=>{
 const c=fixture(t).load();assert.equal(c.writeServerConfigAtomic({payload:{cadastro:{proxyEnabled:true},robe:{publishWithProxy:true},virtus:{proxyEnabled:false,sessionRhythm:{enabled:false}}}}).ok,true);
});
