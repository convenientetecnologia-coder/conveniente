'use strict';
function inspect(){
 if(!/^(?:www\.|web\.|m\.|mbasic\.)?(?:facebook|messenger)\.com$/.test(location.hostname))return {state:'none'};
 const norm=t=>String(t||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/\s+/g,' ').trim();
 const visible=e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>2&&r.height>2&&s.display!=='none'&&s.visibility!=='hidden'};
 const text=norm(document.body?.innerText),headings=[...document.querySelectorAll('h1,h2,[role="heading"],[role="dialog"],[aria-modal="true"]')].filter(visible).filter(e=>!e.closest('[role="grid"],[role="feed"],[role="row"]')).map(e=>norm(e.innerText));
 const social=[...document.querySelectorAll('[role="grid"],[role="feed"]')].some(visible);
 const prompt=/confirme que esta conta (?:da meta )?e sua|confirmar que esta conta e sua|entre com outro dispositivo para desbloquear|verifique suas informacoes de login para desbloquear sua conta meta|confirm this (?:meta )?account is yours/;
 const dialog=[...document.querySelectorAll('[role="dialog"],[aria-modal="true"]')].filter(visible).find(e=>prompt.test(norm(e.innerText)));
 const protect=!social&&headings.some(t=>/proteja sua conta para continuar usando o facebook|secure your account to continue using facebook/.test(t))&&/detectamos atividade suspeita|we detected suspicious activity/.test(text);
 const security=protect||headings.some(t=>prompt.test(t))||(!social&&prompt.test(text)&&/restringimos sua conta|pode ter sido (?:invadida|hackeada)|provar que esta conta|belongs to you/.test(text));
 const gateText=dialog?norm(dialog.innerText):!social?text:headings.join(' ');
 const headingText=headings.join(' ');
 const inputs=[...document.querySelectorAll('input')].filter(visible);
 const hasPassword=inputs.some(e=>e.type==='password');
 const hasLogin=inputs.some(e=>['email','tel'].includes(e.type)||/email|e-mail|telefone|phone|login|username/.test(norm([e.name,e.placeholder,e.autocomplete,e.getAttribute?.('aria-label')].join(' '))));
 // Credential fields outrank every incidental mention of email/phone/code in
 // footer text, recovery links or scripts. Let the native login driver own it.
 if(hasPassword&&hasLogin)return {state:'none'};
 const newPassword=/(?:agora )?crie (?:uma )?nova senha|inserir nova senha|(?:now )?create a new password/.test(headingText);
 if(!social&&newPassword&&(/(?:sua )?(?:antiga|old) senha|senha.{0,30}nao e mais segura|old password|no longer secure|salvar alteracoes|save changes/.test(gateText)||[...document.querySelectorAll('input[type="password"]')].some(visible)))return {state:'password',reason:'password_change_required'};
 const choiceHeading=/escolha uma forma de confirmar sua identidade|escolha.{0,40}(?:receber|codigo)|como.{0,40}receber.{0,25}codigo|choose a way to confirm|choose.{0,40}(?:receive|code)/.test(headingText);
 const codeHeading=/verifique seu e-?mail|check your email|confirm your email|verifique seu telefone|codigo.{0,70}(?:enviamos|sms|whatsapp|e-?mail|telefone)|(?:sms|whatsapp|e-?mail|telefone).{0,70}codigo/.test(headingText);
 const otp=inputs.some(e=>e.type!=='password'&&!['email','tel'].includes(e.type)&&(/one-time-code|code|codigo|approvals|confirmation/.test(norm([e.name,e.placeholder,e.autocomplete,e.getAttribute?.('aria-label')].join(' ')))||codeHeading));
 const verification=security||!social&&(choiceHeading||codeHeading||/confirme sua identidade|confirmar sua identidade|confirm your identity|verify your identity/.test(headingText));
 if(verification&&/selfie.{0,50}video|video.{0,50}selfie|grave (?:um|uma).{0,25}video/.test(gateText))return {state:'selfie',reason:'identity_confirm_selfie'};
 if(verification&&(choiceHeading||codeHeading)){
  const scope=dialog||document;
  const options=social&&!dialog?[]:[...scope.querySelectorAll('button,[role="button"],label,[role="radio"]')].filter(visible).map(e=>norm(e.innerText));
  const radios=!(social&&!dialog)&&[...scope.querySelectorAll('input[type="radio"],[role="radio"]')].some(visible);
  const phone=choiceHeading&&options.some(t=>(radios||/codigo|code/.test(t))&&/telefone|phone|\bsms\b/.test(t))||otp&&codeHeading&&/telefone|phone|\bsms\b/.test(headingText);
  const whatsapp=choiceHeading&&options.some(t=>(radios||/codigo|code/.test(t))&&/whatsapp/.test(t))||otp&&codeHeading&&/whatsapp/.test(headingText);
  const email=choiceHeading&&options.some(t=>(radios||/codigo|code/.test(t))&&/e-?mail/.test(t))||otp&&codeHeading&&/e-?mail/.test(headingText);
  if(phone||whatsapp||email)return {state:'code',phone,whatsapp,...(email?{email:true}:{}),reason:phone&&whatsapp?'account_code_phone_whatsapp':phone?'account_code_phone':whatsapp?'account_code_whatsapp':'account_code_email'};
 }
 const starts=['comecar','iniciar etapas de seguranca','get started','start security steps','continuar','continue'];
 const entry=security&&[...document.querySelectorAll('button,[role="button"],a[role="link"]')].some(e=>visible(e)&&!e.disabled&&e.getAttribute('aria-disabled')!=='true'&&starts.includes(norm(e.getAttribute('aria-label')||e.innerText)));
 if(security&&!entry&&/o dispositivo que esta usando nao corresponde a conta que voce quer desbloquear/.test(gateText)&&/nao e seguro continuar/.test(gateText))return {state:'device',reason:'device_unlock_required'};
 return entry?{state:'entry',reason:'account_security_entry'}:security?{state:'security',reason:'account_security_unresolved'}:{state:'none'};
}
const attempted=new WeakMap();
async function check({page,nome,advance=true,clock=Date.now,sleep=ms=>new Promise(r=>setTimeout(r,ms)),persist=save,timeoutMs=120000,assertHealthy=()=>require('./interactionLease').assert(page)}){
 const navigating=error=>/Execution context was destroyed|Cannot find context with specified id|Navigating frame was detached|Attempted to use detached Frame/i.test(String(error?.message||error));
 const read=async()=>{assertHealthy();try{const value=await page.evaluate(inspect);assertHealthy();return value}catch(error){if(!navigating(error))throw error;return {state:'loading',reason:'security_navigation_pending'}}};
 let current=await read();
 if(current.state==='loading'){
  const until=clock()+timeoutMs;while(current.state==='loading'&&clock()<until){await sleep(500);current=await read();}
 }
 // The checkpoint title and its controls mount separately. A recognized
 // security page without its Start button is an unfinished step, not a verdict.
 if(current.state==='security'&&advance){
  const until=clock()+timeoutMs;let readySince=null;
  while(clock()<until){
   await sleep(500);current=await read();
   if(['entry','code','selfie','device','password'].includes(current.state))break;
   if(current.state==='none'){if(readySince===null)readySince=clock();if(clock()-readySince>=2000)break}else readySince=null;
  }
 }
 if(current.state==='entry'&&advance){
  const last=attempted.get(page);
  if(last===undefined||clock()-last>=45000){
   attempted.set(page,clock());
   assertHealthy();
   const clicked=await page.evaluate(()=>{
    const norm=t=>String(t||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/\s+/g,' ').trim();
    const visible=e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>2&&r.height>2&&s.display!=='none'&&s.visibility!=='hidden'};
    const prompt=/confirme que esta conta (?:da meta )?e sua|confirmar que esta conta e sua|entre com outro dispositivo para desbloquear|verifique suas informacoes de login para desbloquear sua conta meta|confirm this (?:meta )?account is yours/;
    const scope=[...document.querySelectorAll('[role="dialog"],[aria-modal="true"]')].filter(visible).find(e=>prompt.test(norm(e.innerText)))||document;
    const text=norm(scope===document?document.body?.innerText:scope.innerText);
    const protect=scope===document&&[...document.querySelectorAll('h1,h2,[role="heading"]')].filter(visible).some(e=>/proteja sua conta para continuar usando o facebook|secure your account to continue using facebook/.test(norm(e.innerText)))&&/detectamos atividade suspeita|we detected suspicious activity/.test(text);
    if(!prompt.test(text)&&!protect)return false;
    if(scope===document&&[...document.querySelectorAll('[role="grid"],[role="feed"]')].some(visible))return false;
    for(const e of scope.querySelectorAll('button,[role="button"],a[role="link"]')){const r=e.getBoundingClientRect(),s=getComputedStyle(e);if(r.width>2&&r.height>2&&s.display!=='none'&&s.visibility!=='hidden'&&!e.disabled&&e.getAttribute('aria-disabled')!=='true'&&['comecar','iniciar etapas de seguranca','get started','start security steps','continuar','continue'].includes(norm(e.getAttribute('aria-label')||e.innerText))){e.click();return true}}return false;
   }).catch(error=>{if(!navigating(error))throw error;return 'navigation_pending'});
   // A click can navigate before its evaluation ACK. Observe the new screen;
   // do not replay the click or treat that context loss as rejected cookies.
   if(clicked){const until=clock()+timeoutMs;let readySince=null;while(clock()<until){await sleep(500);current=await read();if(['code','selfie','device','password'].includes(current.state))break;if(current.state==='none'){if(readySince===null)readySince=clock();if(clock()-readySince>=2000)break}else readySince=null;}}
  }
 }
 if(['selfie','code','device','password'].includes(current.state)){assertHealthy();await persist(nome,current);return {ok:false,...current};}
 if(current.state!=='none')return {ok:false,...current,reason:'security_step_unconfirmed'};
 return {ok:true,state:'ready'};
}
async function save(nome,state){
 await require('./manifestStore').update(nome,man=>{man=man||{};const f=man.accountFlags=man.accountFlags||{};
  if(state.state==='password')return require('./passwordRenewal').mark(man);
  if(state.state==='code'){f.accountCodeEmail=state.email===true;f.accountCodePhone=state.phone===true;f.accountCodeWhatsapp=state.whatsapp===true;f.accountCodeAt=Date.now();f.accountCodeReason=state.reason;f.identityRequired=false;f.identitySubmitted=false;}
  else if(state.state==='selfie'){f.identityRequired=true;f.identityRequiredAt=Date.now();f.identityRequiredSource='account_security_gate';}
  // Operator policy: an explicit device-unlock mismatch joins the existing
  // Confirmar Zap/Tel/Email recovery bucket. Preserve the exact screen reason;
  // do not invent an observed phone, WhatsApp or email code channel.
  else if(state.state==='device'){f.whatsappConfirm=true;f.whatsappConfirmAt=Date.now();f.whatsappConfirmReason=state.reason;f.accountCodeReason=state.reason;}
  if(['code','device','password','selfie'].includes(state.state)){
    for(const k of Object.keys(f))if(k.startsWith('captchaCheckpoint'))delete f[k];
  }
  if(state.state==='code'||state.state==='device'){delete man.loginFlow;delete f.loginRequired;delete f.loginRemediateFailed;delete f.loginRemediateFailedReason;}
  man.accountSecurity={state:state.state,reason:state.reason,at:Date.now()};return man;
 });
}
function fromFlags(flags={}){
 if(flags.banned)return 'banned';
 if(flags.passwordChangeRequired)return 'password_change_required';
 if(flags.accountCodeEmail||flags.accountCodePhone||flags.accountCodeWhatsapp)return 'account_code';
 if(flags.identityRequired||flags.identitySubmitted)return 'identity_required';
 if(flags.captchaCheckpoint)return 'captcha_checkpoint';
 if(flags.twoFactor)return 'two_factor';
 if(flags.whatsappConfirm)return 'account_code';
 if(flags.idVirtus)return 'id_virtus';
 if(flags.marketplaceDisabled)return 'marketplace_disabled';
 return null;
}
async function assertAllowed(page,nome){
 const browser=require('./browser');const ban=await browser.detectAccountSuspended(page);
 if(ban.banned){await require('./manifestStore').update(nome,m=>{m=m||{};m.accountFlags={...m.accountFlags,banned:true,bannedAt:Date.now(),bannedReason:ban.reason,bannedText:ban.snippet};return m});throw Error('account_security:banned')}
 const result=await check({page,nome});if(!result.ok)throw Error('account_security:'+result.reason);
 return result;
}
module.exports={inspect,check,assertAllowed,fromFlags};
