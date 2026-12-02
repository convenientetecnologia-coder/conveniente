'use strict';
const policy=require('./marketplaceIdentityState');
function inspectCard(id){
 if(!/\/marketplace\/you\/selling/.test(location.pathname))return {found:false,reason:'not_selling'};
 const norm=s=>String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/\s+/g,' ').trim();
 const visible=e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>2&&r.height>2&&s.display!=='none'&&s.visibility!=='hidden'};
 for(const link of document.querySelectorAll('a[href*="/marketplace/item/"]')){
  const match=String(link.getAttribute('href')).match(/\/marketplace\/item\/(\d+)/);if(match?.[1]!==id||!visible(link))continue;
  let root=link;
  for(let depth=0;depth<12&&root&&root!==document.body;depth++,root=root.parentElement){
   const text=norm(root.innerText);if(text.length>6000)break;
   const own=/marcar como indisponivel|marcar como vendido|turbinar classificado|boost listing|mark as (?:sold|unavailable)/.test(text);
   const dated=/anunciado em|listed on|anunciado (?:ha|hoje|ontem)|listed (?:today|yesterday)|\b(?:minutos?|horas?)\b/.test(text);
   const ids=new Set([...root.querySelectorAll('a[href*="/marketplace/item/"]')].map(e=>String(e.getAttribute('href')).match(/\/marketplace\/item\/(\d+)/)?.[1]).filter(Boolean));
   if(own&&dated&&ids.size===1){
    const identityRequired=/confirm\w* (?:sua |your )?identidade|verify your identity|confirm your identity|acao necessaria|action required|documento de identidade/.test(text);
    return {found:true,listingId:id,ownListing:true,identityRequired,cardReady:true,pending:/em analise|em revisao|sendo analisad|under review|being reviewed/.test(text),rejected:/nao aprovado|rejeitad|rejected|not approved/.test(text),duplicate:/duplicad|duplicate/.test(text),source:'exact_seller_card'};
   }
  }
 }
 return {found:false,listingId:id,reason:'exact_seller_card_not_loaded'};
}
async function read(page,probe,{now=Date.now,sleep=ms=>new Promise(r=>setTimeout(r,ms)),maxMs=60000,readData,readCard}={}){
 const until=now()+maxMs;let stableSince=null,last=null;
 while(now()<until){
  const data=readData?await readData():await require('./robePublishEvidence').readSellerListingState(page,probe.listingId).catch(()=>null);
  const card=readCard?await readCard():await page.evaluate(inspectCard,probe.listingId).catch(()=>null);
  const evidence=card?.found?card:data?.active?{...data,identityRequired:false,cardReady:true}:data;
  const decision=policy.verdict(probe,evidence,now());last={decision,evidence};
  if(decision==='required')return last;
  if(decision==='clear'){if(stableSince===null)stableSince=now();if(now()-stableSince>=2000)return last;}else stableSince=null;
  await sleep(1000);
 }
 return {decision:'unknown',evidence:last?.evidence,reason:'identity_probe_not_confirmed'};
}
module.exports={inspectCard,read};
