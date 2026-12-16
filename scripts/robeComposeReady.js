'use strict';

// Runs inside the page. A client-side route can leave the listing page's
// main mounted behind the editor, including its unrelated progress bars.
function inspect(phase, detail=false){
 const norm=s=>String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/\s+/g,' ').trim();
 const result=(ready,reason,placement='unknown')=>detail?{ready,reason,placement}:ready;
 if(document.readyState==='loading'||!document.body)return result(false,'loading');
 const visible=e=>{
  const r=e.getBoundingClientRect(),s=getComputedStyle(e);
  return r.width>3&&r.height>3&&s.display!=='none'&&s.visibility!=='hidden'&&s.opacity!=='0'&&
    !e.closest('[aria-hidden="true"],[inert],[hidden]');
 };
 const modal=[...document.querySelectorAll('[aria-modal="true"],dialog[open]')].filter(visible);
 const root=modal.at(-1)||document.body;
 const fields={before_title:'titulo',before_price:'preco',before_category:'categoria',before_condition:'condicao',before_location:'localizacao',before_description:'descricao'};
 const field=fields[phase];
 const names=e=>[
  e.getAttribute('aria-label'),e.getAttribute('placeholder'),
  ...(e.getAttribute('aria-labelledby')||'').split(/\s+/).filter(Boolean).map(id=>document.getElementById(id)?.innerText),
  ...Array.from(e.labels||[],l=>l.innerText),
  e.innerText?.split('\n')[0]
 ].map(norm).filter(Boolean);
 const match=(e,key)=>names(e).some(name=>name===key||name.startsWith(key+' ')||name.startsWith(key+':'));
 const input='input:not([type="hidden"]):not([type="file"]),textarea,[role="textbox"],[role="combobox"],button[aria-haspopup],[role="button"][aria-haspopup]';
 const controls=[...root.querySelectorAll(input)].filter(e=>visible(e)&&!e.matches(':disabled,[readonly]')&&!e.closest('[aria-disabled="true"]'));
 const candidates=controls.filter(e=>field?match(e,field):match(e,'titulo')||match(e,'categoria'));
 // A combobox label can wrap its own input. Count that as a single control.
 const distinct=candidates.filter(e=>!candidates.some(other=>other!==e&&e.contains(other)));
 if(!distinct.length)return result(false,'control_missing');
 if(field&&distinct.length!==1)return result(false,'control_ambiguous');
 const control=distinct[0];
 const surface=control.closest('[role="dialog"],dialog,[role="main"],main,form,aside,[role="complementary"]')||root;
 const first=document.querySelector('[role="main"]');
 const placement=first?.contains(control)?'first_main':control.closest('[role="dialog"],dialog')?'dialog':first?'other_panel':'document';
 if(control.closest('[aria-busy="true"]')||[...surface.querySelectorAll('[aria-busy="true"],[role="progressbar"]')].some(visible))return result(false,'controls_loading',placement);
 return result(true,'ready',placement);
}

async function ensure(page,phase){
 let last;
 const ready=await require('./robeCategory').wait(page,async()=>{
  last=await page.evaluate(inspect,phase,true);
  return last?.ready===true;
 },{timeoutMs:120000});
 if(!ready){
  const error=Error('robe_compose_not_ready:'+phase);
  error.composeEvidence=last||{ready:false,reason:'budget_exhausted',placement:'unknown'};
  throw error;
 }
 return last;
}
// Only a newly opened, blank item editor above a different main is eligible.
// Never discard a draft, leave a security dialog or replay a submission.
function isBlankOverlay(){
 const visible=el=>{
  const r=el.getBoundingClientRect(),s=getComputedStyle(el);
  return r.width>2&&r.height>2&&s.visibility!=='hidden'&&s.display!=='none'&&s.opacity!=='0';
 };
 const dialogs=[...document.querySelectorAll('[role="dialog"],dialog[open],[aria-modal="true"]')].filter(visible);
 if(dialogs.length!==1||document.querySelector('input[type="password"],input[autocomplete="one-time-code"],iframe[src*="captcha"]'))return false;
 const dlg=dialogs[0];
 if(![...document.querySelectorAll('main,[role="main"]')].some(m=>!dlg.contains(m)&&!m.contains(dlg)))return false;
 if(!dlg.querySelector('input[type="file"][accept*="image"]'))return false;
 if([...dlg.querySelectorAll('input[type=file]')].some(f=>f.files?.length)||dlg.querySelector('img[src^="blob:"],video,[aria-invalid="true"],[role="alert"]'))return false;
 const title=dlg.querySelector('input[aria-label="Título"],input[placeholder="Título"],input[aria-label="Title"],input[placeholder="Title"]');
 if(!title||!visible(title)||title.disabled||title.readOnly)return false;
 const fields=[...dlg.querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=file]),textarea,[contenteditable=true]')];
 return !fields.some(e=>String(e.value??e.innerText??'').trim()&&!/^(localiza[cç][aã]o|location)$/i.test(e.getAttribute('aria-label')||''));
}

async function normalizeBlankOverlay(page,route,open){
 if(!route||route.fallback!==false||!(route.flow>=1&&route.flow<=6)||page.__ctMarketplaceComposerRateLimited?.ts)return false;
 const isEditor=()=>/^https:\/\/(?:web|www)\.facebook\.com\/marketplace\/create(?:\/item)?\/?(?:[?#]|$)/.test(page.url());
 if(!isEditor()||!await page.evaluate(isBlankOverlay))return false;
 const original=page.url();
 return open(async()=>{
  require('./interactionLease').assert(page);
  if(page.url()!==original||page.__ctMarketplaceComposerRateLimited?.ts||!await page.evaluate(isBlankOverlay))return false;
  const timeout=require('./interactionBudget').timeout(page,45000);
  if(timeout<1000)throw Error('navigation_budget_exhausted');
  await page.goto('https://www.facebook.com/marketplace/create/item',{waitUntil:'domcontentloaded',timeout});
  require('./interactionLease').assert(page);
  return true;
 });
}
module.exports={ensure,inspect,isBlankOverlay,normalizeBlankOverlay};
