'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const src=fs.readFileSync(require.resolve('./pcSessionLogin'),'utf8');
function fixture({wrong=false,lostWrite=false,native=true}={}){
 let man={nome:'fixture',cookies:[{name:'c_user',value:'100000001',domain:'.facebook.com'},{name:'xs',value:'old',domain:'.facebook.com'},{name:'datr',value:'device',domain:'.facebook.com'},{name:'fr',value:'previous',domain:'.facebook.com'}]};
 if(native)man.pcNativeSession={identityCookies:[{name:'datr',value:'native-device',domain:'.facebook.com'}]};
 const fresh=[{name:'c_user',value:wrong?'100000002':'100000001',domain:'.facebook.com'},{name:'xs',value:'renewed',domain:'.facebook.com'},{name:'fr',value:'current',domain:'.facebook.com'}];
 const a=src.indexOf('async function persistFreshSessionCookies('),b=src.indexOf('\nasync function readWidget',a);
 const run=vm.runInNewContext('('+src.slice(a,b)+')',{require,pageUrl:()=>'',blockedSaveUrl:()=>false,loginFormStillVisible:async()=>false,badLoginText:async()=>false,humanConfirmScreen:async()=>false,hackedScreen:async()=>false,feedOpened:async()=>true,collectFreshCookies:async()=>({ok:true,cookies:fresh}),cookiesHaveSession:()=>true,
 manifestStore:{read:async()=>man,update:async(_n,patch)=>{if(lostWrite)return undefined;man=patch(man);return man}},logger:{info(){}},Date,Map,String,Array,Error});
 return {run:()=>run({},'fixture'),get man(){return man}};
}
test('saving renewed sessions preserves device cookies and accepts Facebook renewal of a cookie',async()=>{
 const f=fixture();assert.equal((await f.run()).ok,true);const get=n=>f.man.cookies.find(c=>c.name===n)?.value;
 assert.equal(get('datr'),'native-device');assert.equal(get('fr'),'current');assert.equal(get('xs'),'renewed');assert.equal(f.man.sessionRejected,false);assert.equal(f.man.pcNativeSession.source,'local_chrome');
});

test('first native save does not merge imported device cookies into its local snapshot',async()=>{
 const f=fixture({native:false});await f.run();assert.equal(f.man.cookies.some(c=>c.name==='datr'),false);assert.equal(f.man.pcNativeSession.identityCookies.length,1);
});
test('different account or failed storage is never reported as a saved session',async()=>{
 for(const options of [{wrong:true},{lostWrite:true}]){const f=fixture(options);await assert.rejects(f.run(),/cadastro_account_identity_mismatch|pc_session_save_unconfirmed/);assert.equal(f.man.cookies.find(c=>c.name==='xs').value,'old')}
});
