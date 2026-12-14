'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {assertJar}=require('./accountCookieOwnership');
const man={nome:'account-a',expectedFacebookUserId:'123',cookies:[{name:'c_user',value:'123'},{name:'xs',value:'fixture'}]};
test('work contexts accept only the session owned by their account',()=>{
 assert.equal(assertJar('account-a',man,[{name:'c_user',value:'123'},{name:'xs',value:'fixture'}]),true);
 assert.throws(()=>assertJar('account-b',man,[{name:'c_user',value:'123'}]),/cookie_profile_owner_mismatch/);
 assert.throws(()=>assertJar('account-a',man,[{name:'c_user',value:'456'},{name:'xs',value:'fixture'}]),/cadastro_account_identity_mismatch/);
 assert.equal(assertJar('account-a',man,[]),false);
});
test('account mismatch cannot be hidden by providing duplicate conflicting session identities',()=>{
 assert.throws(()=>assertJar('account-a',man,[{name:'c_user',value:'123'},{name:'c_user',value:'456'},{name:'xs',value:'fixture'}]),/cadastro_account_identity_mismatch/);
});
