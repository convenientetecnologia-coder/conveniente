'use strict';
// Only invoked after this credential driver's submission. Not a global dismiss rule.
function inspect(){
 const norm=s=>String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/\s+/g,' ').trim();
 const visible=e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e),hidden=e.closest('[aria-hidden="true"]');return r.width>2&&r.height>2&&s.display!=='none'&&s.visibility!=='hidden'&&Number(s.opacity)!==0&&!e.closest('[inert]')&&(!hidden||hidden.id==='scrollview')};
 if(!/(^|\.)(facebook|messenger)\.com$/.test(location.hostname)&&location.href!=='about:srcdoc')return {blocked:true};
 if(!document.body)return {loading:true};
 const buttons=[...document.querySelectorAll('button,[role="button"],a,[role="link"],input[type="submit"],input[type="button"],div[tabindex="0"],span')].filter(e=>visible(e)&&!e.disabled&&e.getAttribute('aria-disabled')!=='true'&&!e.closest('[aria-disabled="true"]'));
 const wanted=['ignorar','skip','ignore'];
 const hasIgnore=buttons.some(e=>wanted.includes(norm(e.getAttribute('aria-label')))||wanted.includes(norm(e.innerText||e.textContent||e.value)));
 // The operator requested this button after password submission. Background controls
 // and the language of the notice must not prevent its lookup.
 const inputs=[...document.querySelectorAll('input')].filter(visible);
 const otherStep=buttons.length>0||inputs.some(e=>e.type==='password'||/pin|code|codigo|otp|approvals/i.test([e.name,e.id,e.autocomplete,e.getAttribute('aria-label')].join(' ')));
 return {hasIgnore,otherStep,loading:document.readyState==='loading'&&!hasIgnore,signature:location.href+'|'+buttons.map(e=>norm(e.getAttribute('aria-label')||e.innerText||e.value)).join('|')};
}
async function ignoreTarget(frame){
 return frame.evaluateHandle(()=>{
  const norm=s=>String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/\s+/g,' ').trim();
  const labels=['ignorar','skip','ignore'];
  for(const el of document.querySelectorAll('button,[role="button"],a,[role="link"],input[type="submit"],input[type="button"],div[tabindex="0"],span')){
   if(!labels.includes(norm(el.getAttribute('aria-label')))&&!labels.includes(norm(el.innerText||el.textContent||el.value)))continue;
   const target=el.closest('button,[role="button"],a,[role="link"],[tabindex="0"]')||el;
   const r=target.getBoundingClientRect(),s=getComputedStyle(target);
   const hidden=target.closest('[aria-hidden="true"]');
   if(r.width>2&&r.height>2&&s.display!=='none'&&s.visibility!=='hidden'&&Number(s.opacity)!==0&&!target.disabled&&!target.closest('[aria-disabled="true"],[inert]')&&(!hidden||hidden.id==='scrollview'))return target;
  }return null;
 });
}
async function advance(page,{authenticated=async()=>false,onProgress=async()=>{},timeoutMs=180000,presentOnly=false}={}){
 const until=Date.now()+require('./interactionBudget').timeout(page,timeoutMs);let clicked=false,stableAt=0,signature=null,probeState=null;
 while(Date.now()<until){
  await require('./interactionLease').wait(page);
  let state,scope=page;
  try{
   state=await page.evaluate(inspect);
   for(const frame of page.frames?.()||[]){
    if(frame===page.mainFrame?.())continue;
    let child;try{child=await frame.evaluate(inspect)}catch{continue}
    if(child.hasIgnore){state=child;scope=frame;break}
   }
  }catch(error){
   if(!/execution context was destroyed|cannot find.*context|context.*destroyed|inspected target navigated/i.test(String(error.message||error)))throw error;
   await new Promise(r=>setTimeout(r,250));continue;
  }
  const observed=state.blocked?'outside_supported_document':state.hasIgnore?'ignore_found':state.loading?'document_loading':state.otherStep?'other_controls':'no_controls';
  if(observed!==probeState){probeState=observed;await onProgress({stage:'welcome_probe',ignoreProbe:observed});}
  if(state.blocked)return clicked?{ok:false,error:'login_welcome_next_step_unconfirmed'}:{ok:true,skipped:true};
  if(presentOnly&&!clicked&&!state.hasIgnore)return {ok:true,skipped:true};
  if(!clicked&&!state.hasIgnore&&await require('./loginChallengeEvidence').read(page)){
   await onProgress({stage:'verifying',ignoreProbe:'visible_challenge'});
   return {ok:true,skipped:true,nextStep:'visible_challenge'};
  }
  if(state.hasIgnore){
   stableAt=0;
   if(!clicked){
    const handle=await ignoreTarget(scope);
    try{
     const target=handle.asElement();
     const context={browser:()=>page.browser(),isClosed:()=>page.isClosed(),evaluate:scope.evaluate.bind(scope)};
     const ready=target&&await require('./interactionReadiness').waitElement(context,target,{timeoutMs:Math.min(30000,Math.max(0,until-Date.now())),allowLoading:true,allowAriaHidden:true});
     if(!ready?.ok)return {ok:false,error:'login_welcome_click_unconfirmed'};
     await require('./interactionLease').wait(page);await target.click();
    }finally{await handle.dispose()}
    clicked=true;await onProgress({stage:'welcome_loading',welcomeDismissClicked:true});
   }
  }else if(!state.loading){
   // A click is not success: wait for the prompt to disappear and authentication to be observed.
   if(await authenticated()){
    if(signature!==state.signature||!stableAt){signature=state.signature;stableAt=Date.now()}
    if(Date.now()-stableAt>=2000)return {ok:true,dismissed:clicked};
   }else if(state.otherStep)return clicked?{ok:false,error:'login_welcome_next_step_unconfirmed'}:{ok:true,skipped:true};
   else stableAt=0;
  }
  await new Promise(r=>setTimeout(r,250));
 }
 return {ok:false,error:clicked?'login_welcome_result_unconfirmed':'login_post_submit_surface_unconfirmed'};
}
module.exports={inspect,advance};
