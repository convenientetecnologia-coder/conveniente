'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{openActionNeededListing}=require('./robePostPublishId'),policy=require('./marketplaceIdentityState');
test('Chrome: an old identity card and duplicate warnings do not keep a new healthy publication blocked',async t=>{
 const browser=await require('puppeteer').launch({headless:true,executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',args:['--no-proxy-server','--disable-background-networking']});t.after(()=>browser.close());
 const page=(await browser.pages())[0];await page.setContent(`<main><article><div role="button" aria-label="New ad Anunciado hoje">New ad Anunciado hoje</div><button aria-label="Mais opções para New ad">...</button></article><article><div role="button" aria-label="Old ad Anunciado ontem">Old ad Anunciado ontem</div><p>Confirme sua identidade para publicar este e futuros classificados</p><button aria-label="Mais opções para Old ad">...</button></article><article><div role="button" aria-label="Duplicate ad Anunciado ontem">Duplicate ad Anunciado ontem</div><p>Como este classificado parece ser uma duplicata não foi postado Exclua o e tente novamente</p><button aria-label="Mais opções para Duplicate ad">...</button></article></main>`);
 const scan=await openActionNeededListing(page,{mode:'today',preferTitle:'New ad',dryRun:true});assert.equal(scan.found,false);assert.equal(scan.reason,'action_stale_not_today');assert.equal(scan.listReady,true);
 const now=Date.now(),man={marketplaceIdentity:{state:'pending',phase:'action_required',requiredAt:now-2*86400000},lastRobeSubmission:{confirmedAt:now-1000}};
 policy.confirmDateClear(man,{now,days:['today'],listReady:scan.listReady,noAction:scan.found===false&&scan.ambiguousCount===0});assert.equal(policy.state(man).pending,false);
 await page.setContent('<main><article><div role="button" aria-label="New ad Anunciado hoje">New ad Anunciado hoje</div><p>Confirme sua identidade para publicar</p><button aria-label="Mais opções">...</button></article></main>');
 const required=await openActionNeededListing(page,{mode:'today',dryRun:true});assert.equal(required.found,true);
 await page.setContent('<main><div role="progressbar">Loading</div></main>');const unloaded=await openActionNeededListing(page,{mode:'today',dryRun:true});assert.equal(unloaded.listReady,false);
});
test('Chrome: a nested ID check reuses the publishing page and gate without creating or closing a tab',async t=>{
 const browser=await require('puppeteer').launch({headless:true,executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',args:['--no-proxy-server','--disable-background-networking']});t.after(()=>browser.close());
 const main=(await browser.pages())[0];main.__ctUnifiedAccountPage=true;const other=await browser.newPage();await other.setContent('<p>Existing operator page</p>');
 const session=await require('./accountDirectSession').prepare(browser,'fixture',{config:{virtus:{sessionRhythm:{enabled:true}}}}),rail=await require('./directAccountRail').open({nome:'fixture',browser,batchSize:5});
 try{const result=await require('./isolatedAccountFlow').run({page:main,nome:'fixture',kind:'id'},async page=>{assert.equal(page,main);assert.equal(session.ui.workActive(),true);assert.equal(browser.__ctIsolatedFlow.kind,'id');return {ok:true,skipped:true};});assert.equal(result.ok,true);assert.equal(browser.__ctIsolatedFlow.kind,'publish');assert.equal((await browser.pages()).length,2);assert.equal(await other.$eval('p',e=>e.textContent),'Existing operator page');}
 finally{await rail.destroy();}
 assert.equal(session.ui.workActive(),false);assert.equal(await session.primaryPage(),main);
});
