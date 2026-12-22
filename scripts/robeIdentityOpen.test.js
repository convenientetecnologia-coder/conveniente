'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {openActionNeededListing,clickVerClassificadoMenu,waitListingIdentityPrompt}=require('./robePostPublishId');

test('identity warning cannot select a healthy adjacent listing even when its title is preferred',async()=>{
 const browser=await require('puppeteer').launch({headless:true,executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe'});
 try{const page=await browser.newPage();await page.setContent(`<main><div><p>Confirme sua identidade para publicar este e futuros classificados</p><article><div role="button" aria-label="Anuncio saudavel Anunciado hoje" onclick="window.picked='healthy'">Anuncio saudavel</div><span>Anunciado hoje</span><button aria-label="Mais opções para Anuncio saudavel">...</button></article><article><div role="button" aria-label="Anuncio com exigencia Anunciado hoje" onclick="window.picked='required'">Anuncio com exigencia</div><span>Anunciado hoje</span><p>Mais informações necessárias para publicar esse classificado</p><span>Confirme sua identidade</span><button aria-label="Mais opções para Anuncio com exigencia">...</button></article></div></main>`);
 const result=await openActionNeededListing(page,{mode:'today',preferTitle:'Anuncio saudavel'});
 assert.equal(result.clicked,true,JSON.stringify(result));assert.equal(await page.evaluate(()=>window.picked),'required');
 }finally{await browser.close();}
});

test('global warning without a card association is inconclusive and never clicks a healthy listing',async()=>{
 const browser=await require('puppeteer').launch({headless:true,executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe'});
 try{const page=await browser.newPage();await page.setContent(`<main><div><p>Confirme sua identidade para publicar este e futuros classificados</p><article><div role="button" aria-label="Anuncio saudavel Anunciado hoje" onclick="window.wrong=true">Anuncio saudavel</div><span>Anunciado hoje</span><button aria-label="Mais opções para Anuncio saudavel">...</button></article></div></main>`);
 const result=await openActionNeededListing(page,{mode:'today'});assert.equal(result.found,false,JSON.stringify(result));assert.equal(result.reason,'action_card_unconfirmed');assert.equal(await page.evaluate(()=>!!window.wrong),false);
 }finally{await browser.close();}
});

test('a card that does not open the prompt falls back to its own dated menu, ignoring another ad',async()=>{
 const browser=await require('puppeteer').launch({headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage();
  await page.setContent(`<style>article{padding:20px}span{display:block}</style><main><article><span>Anunciado ontem</span><span>Confirme sua identidade para publicar</span><button aria-label="Mais opções" onclick="window.wrong=true">...</button></article><article><div role="button" aria-label="Frete Anunciado hoje" onclick="window.cardClicked=true">Frete</div><span>Anunciado hoje</span><span>Confirme sua identidade para publicar</span><button aria-label="Mais opções" onclick="const a=document.createElement('a');a.role='menuitem';a.textContent='Ver classificado';a.onclick=()=>{document.body.innerHTML='<button aria-label=&quot;Confirmar identidade&quot;>Confirmar identidade</button>'};document.body.append(a)">...</button></article></main>`);
  const first=await openActionNeededListing(page,{mode:'today'});
  assert.equal(first.method,'listing_card',JSON.stringify(first));assert.equal(await page.evaluate(()=>cardClicked),true);
  const fallback=await openActionNeededListing(page,{mode:'today',preferMore:true});
  assert.equal(fallback.needVerClassificado,true);assert.equal(await page.evaluate(()=>!!window.wrong),false);
  assert.equal(await clickVerClassificadoMenu(page),true);
  assert.equal((await waitListingIdentityPrompt(page,{maxMs:5000})).hasBtn,true);
 }finally{await browser.close()}
});
