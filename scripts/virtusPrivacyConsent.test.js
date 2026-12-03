'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{resolve,isConsent}=require('./virtusPrivacyConsent');
test('privacy recovery is restricted to the Facebook consent route',async()=>{
 for(const url of ['https://example.com/privacy/consent/','https://www.facebook.com/messages','https://www.facebook.com/checkpoint/','https://facebook.com.evil.invalid/privacy/consent/'])assert.equal((await resolve({page:{url:()=>url},dismiss:()=>assert.fail('unrelated page')})).present,false);
 assert.equal(isConsent('https://www.facebook.com/privacy/consent/lgpd_migrated/'),true);
});
test('each consent screen is clicked once and slow transitions keep the chair through the whole flow',async()=>{
 let now=0,step=0,transitionAt=null,clicks=0;
 const page={url:()=>step>=2?'https://www.facebook.com/messages/':'https://www.facebook.com/privacy/consent/lgpd_migrated/',evaluate:async()=>({loading:false,controls:[{label:step?'Confirmar':'Começar',disabled:false}],signature:'screen-'+step})};
 const out=await resolve({page,clock:()=>now,sleep:async ms=>{now+=ms;if(transitionAt!==null&&now>=transitionAt){step++;transitionAt=null}},dismiss:async()=>{clicks++;assert.equal(transitionAt,null);transitionAt=now+45000}});
 assert.equal(out.resolved,true);assert.equal(clicks,2);assert.ok(out.waitedMs>=90000);
});
test('a stuck or disabled consent screen never becomes ready on timeout and is not clicked repeatedly',async()=>{
 for(const disabled of [false,true]){let now=0,clicks=0;const page={url:()=> 'https://www.facebook.com/privacy/consent/lgpd_migrated/',evaluate:async()=>({signature:'same',loading:false,controls:[{label:'Continuar',disabled}]})};const out=await resolve({page,clock:()=>now,sleep:async ms=>{now+=ms},timeoutMs:2000,dismiss:async()=>clicks++});assert.equal(out.resolved,false);assert.equal(out.reason,'privacy_consent_unresolved');assert.equal(clicks,disabled?0:1);}
});
test('a security redirect is returned to health detection and no further consent button is clicked',async()=>{
 let now=0,url='https://www.facebook.com/privacy/consent/lgpd_migrated/',clicks=0;const page={url:()=>url,evaluate:async()=>({signature:'consent',loading:false,controls:[{label:'Confirmar',disabled:false}]})};
 const out=await resolve({page,clock:()=>now,sleep:async ms=>{now+=ms},dismiss:async()=>{clicks++;url='https://www.facebook.com/checkpoint/'}});assert.equal(out.resolved,true);assert.equal(clicks,1);assert.ok(url.includes('checkpoint'));
});
test('privacy recovery never reads or clicks without a healthy proxy chair',async()=>{
 const session={snapshot:()=>({state:'offline'}),turn:{}},page={url:()=> 'https://www.facebook.com/privacy/consent/lgpd_migrated/',browser:()=>({__ctVirtusProxy:session}),evaluate:()=>assert.fail('offline read')};await assert.rejects(resolve({page,dismiss:()=>assert.fail('offline click')}),/interaction_without_healthy_proxy_turn/);
});
