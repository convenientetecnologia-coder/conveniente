'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{timeout}=require('./interactionBudget');
test('network mode keeps its configured timeout',()=>assert.equal(timeout({browser:()=>({})},120000,1000),120000));
test('cadastro authentication steps respect the chair deadline from the session timing',()=>{
 const page={browser:()=>({__ctCadastroProxy:{snapshot:()=>({timing:{absoluteDeadline:100}})}})};
 assert.equal(timeout(page,180000,1000),96000);assert.equal(timeout(page,180000,100000),0);
});
test('isolated flow and human chair never wait past the real connection deadline',()=>{
 const rail={operationSnapshot:()=>({absoluteDeadline:100})};
 assert.equal(timeout({browser:()=>({__ctIsolatedFlow:{rail,deadlineAt:80000}})},120000,1000),79000);
 assert.equal(timeout({browser:()=>({__ctVirtusProxy:{turn:{lease:{snapshot:()=>({absoluteDeadline:100})}}}})},120000,1000),96000);
 assert.equal(timeout({browser:()=>({__ctIsolatedFlow:{rail}})},120000,100000),0);
});
test('the publication cycle deadline is scoped to its work page and cannot extend a proxy grant',()=>{
 const {setPageDeadline,clearPageDeadline}=require('./interactionBudget');
 const page={browser:()=>({__ctIsolatedFlow:{rail:{operationSnapshot:()=>({absoluteDeadline:900})}}})};
 const otherPage={browser:()=>({})};
 setPageDeadline(page,1200000);
 assert.equal(timeout(page,1200000,0),897000);
 assert.equal(timeout(otherPage,1200000,0),1200000);
 setPageDeadline(page,Date.now()-1);
 assert.throws(()=>require('./interactionLease').assert(page),error=>error.code==='robe_cycle_watchdog');
 clearPageDeadline(page);
 assert.equal(timeout(page,1200000,0),897000);
});
