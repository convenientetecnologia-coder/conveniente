'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const s=fs.readFileSync(require.resolve('./worker'),'utf8').replace(/\r\n/g,'\n');
const begin=s.indexOf("          await recordLoginFlow(nome,{stage:'cookies',cookiesAttempted:true});pushStep({ step: 'attempt1_restore_cookies' });");
const end=s.indexOf("      } else {\n        pushStep({ step: 'saved_cookie_restore_skipped'",begin);
const block=s.slice(begin,end).trimEnd();
function run(error){assert.ok(begin>0&&end>begin);const ctx={pcGate:{tryExistingPcSession:async()=>{throw Error(error)}},recordLoginFlow:async()=>{},pushStep(){},pSession:{},nome:'a',sessionRestored:false};vm.createContext(ctx);return vm.runInContext('(async()=>{try{'+block+';return "continue_login"})()',ctx);}
test('confirmed security challenge stops before password flow, technical session uncertainty can continue',async()=>{
 for(const error of ['account_security:account_code_phone_whatsapp','account_security:account_code_email','account_security:captcha'])await assert.rejects(run(error),new RegExp(error));
 assert.equal(await run('cookie_session_unconfirmed'),'continue_login');
});
