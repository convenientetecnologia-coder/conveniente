'use strict';
const policy=require('./marketplaceIdentityState');
function inspectCard(id){
 if(!/\/marketplace\/you\/selling/.test(location.pathname))return {found:false,reason:'not_selling'};
 const norm=s=>String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/\s+/g,' ').trim();
 const visible=e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>2&&r.height>2&&s.display!=='none'&&s.visibility!=='hidden'};
 let matched=0,owned=0,datedCount=0;
 const links=[...document.querySelectorAll('a[href*="/marketplace/item/"]')];
 for(const link of links){
  const match=String(link.getAttribute('href')).match(/\/marketplace\/item\/(\d+)/);if(match?.[1]!==id||!visible(link))continue;
  matched++;let root=link;
  for(let depth=0;depth<12&&root&&root!==document.body;depth++,root=root.parentElement){
   const text=norm(root.innerText);if(text.length>6000)break;
   const own=/marcar como indisponivel|marcar como vendido|turbinar classificado|boost listing|mark as (?:sold|unavailable)/.test(text);
   const dated=/anunciado em|listed on|anunciado (?:ha|hoje|ontem)|listed (?:today|yesterday)|\b(?:minutos?|horas?)\b/.test(text);
   if(own)owned++;if(dated)datedCount++;
   const ids=new Set([...root.querySelectorAll('a[href*="/marketplace/item/"]')].map(e=>String(e.getAttribute('href')).match(/\/marketplace\/item\/(\d+)/)?.[1]).filter(Boolean));
   if(own&&dated&&ids.size===1){
    const identityRequired=/confirm\w* (?:sua |your )?identidade|verify your identity|confirm your identity|acao necessaria|action required|documento de identidade/.test(text);
    return {found:true,listingId:id,ownListing:true,identityRequired,cardReady:true,pending:/em analise|em revisao|sendo analisad|under review|being reviewed/.test(text),rejected:/nao aprovado|rejeitad|rejected|not approved/.test(text),duplicate:/duplicad|duplicate/.test(text),source:'exact_seller_card'};
   }
  }
 }
 return {found:false,listingId:id,reason:'exact_seller_card_not_loaded',visibleListingLinks:links.filter(visible).length,matchedLinks:matched,ownedContainers:owned,datedContainers:datedCount};
}
function reasonFor(evidence){
 if(!evidence?.found)return evidence?.reason||'exact_listing_not_loaded';
 if(!evidence.ownListing)return 'ownership_not_confirmed';
 if(evidence.identityRequired)return 'identity_required';
 if(evidence.rejected)return 'listing_rejected';
 if(evidence.duplicate)return 'listing_duplicate';
 if(evidence.pending||evidence.underReview)return 'listing_under_review';
 return evidence.cardReady?'clear':'listing_status_not_confirmed';
}
function advanceSellerFeed(id){
 if(!/\/marketplace\/you\/selling/.test(location.pathname))return false;
 const links=[...document.querySelectorAll('a[href*="/marketplace/item/"]')];
 const target=links.find(e=>String(e.getAttribute('href')).match(/\/marketplace\/item\/(\d+)/)?.[1]===id);
 if(target){target.scrollIntoView({block:'center'});return true;}
 if(!links.length)return false;
 let scroller=links[0].parentElement;
 while(scroller&&scroller!==document.body){
  if(scroller.scrollHeight>scroller.clientHeight+100&&/auto|scroll/.test(getComputedStyle(scroller).overflowY))break;
  scroller=scroller.parentElement;
 }
 scroller=scroller&&scroller!==document.body?scroller:document.scrollingElement;
 if(!scroller)return false;
 const before=scroller.scrollTop;scroller.scrollTop+=Math.max(400,Math.round(scroller.clientHeight*.75));return scroller.scrollTop>before;
}
async function read(page,probe,{now=Date.now,sleep=ms=>new Promise(r=>setTimeout(r,ms)),maxMs=120000,readData,readCard,recover,advance,assertHealthy=async()=>{}}={}){
 const start=now(),until=start+maxMs;let stableSince=null,last=null,recovered=false,reads=0,scrolls=0,lastScroll=0;
 while(now()<until){
  await assertHealthy();
  const data=readData?await readData():await require('./robePublishEvidence').readSellerListingState(page,probe.listingId).catch(()=>null);
  const card=readCard?await readCard():await page.evaluate(inspectCard,probe.listingId).catch(()=>null);
  // An explicit challenge on either source takes precedence over an older
  // optimistic card. Absent DOM nodes cannot override seller data either.
  const evidence=data?.identityRequired?data:card?.found?card:data?.active?{...data,identityRequired:false,cardReady:true}:data?.found?data:card||data;
  const decision=policy.verdict(probe,evidence,now());last={decision,evidence,reason:reasonFor(evidence),reads:++reads,reloaded:recovered,scrolls};
  if(decision==='required')return last;
  if(decision==='clear'){if(stableSince===null)stableSince=now();if(now()-stableSince>=2000)return last;}else stableSince=null;
  // SPA navigation after posting can leave only the create-page JSON behind.
  // One fresh seller navigation obtains current seller data under the same lease.
  if(!evidence?.found&&!recovered&&recover&&now()-start>=10000){recovered=true;await recover();stableSince=null;continue;}
  if(!evidence?.found&&recover&&recovered&&advance&&now()-start>=25000&&now()-lastScroll>=4000&&scrolls<16){await advance();lastScroll=now();scrolls++;}
  await sleep(1000);
 }
 return {...last,decision:'unknown',reason:last?.reason||'identity_probe_budget_exhausted',elapsedMs:now()-start};
}
module.exports={inspectCard,read,reasonFor,advanceSellerFeed};
