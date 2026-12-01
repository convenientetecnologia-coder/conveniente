'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{assess}=require('./accountWorkStatus');
const ctrl=(inbox)=>({trabalhando:true,virtus:{},browser:{__ctVirtusProxy:{snapshot:()=>({lastInbox:inbox})}}});
test('an open runtime alone never counts unresolved login, security hold or unverified inbox as working',()=>{
 assert.equal(assess({ctrl:ctrl({ok:false,reason:'hacked_review'}),loginFlow:{stage:'incomplete',at:100}}).working,false);
 assert.equal(assess({ctrl:ctrl(null)}).reason,'inbox_not_verified');
 assert.equal(assess({ctrl:ctrl({ok:true,at:200}),want:{humanHold:true}}).reason,'human_hold');
 assert.equal(assess({ctrl:ctrl({ok:true,at:200}),flags:{loginRequired:true},loginFlow:{stage:'incomplete',at:100}}).reason,'login_unresolved');
 assert.equal(assess({ctrl:ctrl({ok:true,at:200}),flags:{captchaCheckpoint:true}}).reason,'account_restriction');
});
test('a later verified inbox clears an obsolete login badge without treating planned proxy disconnection as failure',()=>{
 const input={ctrl:ctrl({ok:true,at:200}),loginFlow:{stage:'incomplete',at:100,error:'login_not_completed'}};
 assert.equal(assess(input).working,true);assert.equal(assess(input).virtusOnline,true);assert.equal(assess(input).loginStatus,null);
 input.loginFlow.at=300;assert.equal(assess(input).working,false);assert.equal(assess(input).loginStatus.key,'incomplete');
});
test('cadastro, configuration and opening barrier stay distinct from rejected credentials',()=>{
 const c=ctrl({ok:true,at:200});
 assert.equal(assess({ctrl:c,want:{provisioningPending:true}}).reason,'cadastro_unresolved');
 assert.equal(assess({ctrl:c,batchHeld:true}).reason,'opening_batch');
 c.configurando=true;assert.equal(assess({ctrl:c}).reason,'configuring');
 assert.equal(assess({}).reason,'browser_closed');
});
