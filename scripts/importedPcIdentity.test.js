'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const identity = require('./importedPcIdentity');

const fp = {viewport:{width:1536,height:864},dpr:1.25,hardwareConcurrency:12,deviceMemory:16,maxTouchPoints:0,platform:'Win32',uaString:'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.8078.80 Safari/537.36'};
const anti = {cohortId:'supplier-cohort',webglVendor:'Supplier vendor',webglRenderer:'Supplier renderer',deviceMemory:16,seed:1987,canvasNoise:3,audioNoise:0.00004,navigatorLanguage:'pt-BR',timezone:'America/Sao_Paulo'};
test('new PC imports preserve the entire supplied identity rather than rebuilding it from a preset',()=>{
 const out=identity.fromImport({accountFp:fp,antiDetect:anti,uaPresetId:'supplier-17',preset:{id:'different',uaString:'different',viewport:{width:800,height:600}}});
 assert.deepEqual(out.fp,fp);assert.deepEqual(out.antiDetect,anti);assert.equal(out.uaString,fp.uaString);assert.equal(out.uaPresetId,'supplier-17');
 assert.equal(out.uaCh.fullVersionList.find(x=>x.brand==='Google Chrome').version,'156.0.8078.80');
 out.fp.viewport.width=800;assert.equal(fp.viewport.width,1536);
});
test('runtime uses all current FP and anti-detect fields without rewriting the manifest',()=>{
 const imported=identity.fromImport({accountFp:fp,antiDetect:anti});
 const state=identity.runtime(imported,{timezone:'UTC',navigatorLanguage:'en-US'});
 assert.deepEqual(state.viewport,{width:1536,height:864,deviceScaleFactor:1.25,isMobile:false,hasTouch:false});
 for(const key of ['hardwareConcurrency','deviceMemory','maxTouchPoints','platform'])assert.equal(state.hooks[key],fp[key]);
 for(const key of ['webglVendor','webglRenderer','canvasNoise','audioNoise','timezone','navigatorLanguage'])assert.equal(state.hooks[key],anti[key]);
 assert.deepEqual(state.hooks.navigatorLanguages,['pt-BR']);assert.deepEqual(imported.antiDetect,anti);
 const withCatalog=identity.runtime(imported,{plugins:['Known PDF plugin'],fonts:['Known font']});
 assert.deepEqual(withCatalog.hooks.plugins,['Known PDF plugin']);assert.deepEqual(withCatalog.hooks.fonts,['Known font']);
});
test('legacy profiles are not silently migrated and malformed imports never generate another identity',()=>{
 assert.equal(identity.fromImport({}),null);assert.equal(identity.runtime({fp},{}),null);
 for(const bad of [{...fp,viewport:{width:0,height:864}},{...fp,dpr:0},{...fp,hardwareConcurrency:0}])assert.throws(()=>identity.fromImport({accountFp:bad,antiDetect:anti}),/imported_pc/);
 assert.throws(()=>identity.fromImport({accountFp:fp,antiDetect:null}),/imported_pc/);
});
