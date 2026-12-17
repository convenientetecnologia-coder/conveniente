'use strict';
function admissionRescue(want,manifest,bootAt){
 const flow=manifest?.loginFlow||{},result=want?.provisioningResult;
 const transport=['blocked','failed'].includes(result?.state)&&require('./stockProvisionRetry').isAdmissionTransport(result.error)&&Number(want.cadastroTransportRecoveryVersion||0)<1;
 const abandoned=want?.active!==true&&flow.stage==='waiting_proxy'&&Number(flow.at)>0&&Number(flow.at)<bootAt&&Number(flow.at)>Number(want.cadastroAdmissionRecoveryAt||0);
 return {transport,abandoned};
}
function eligible(want,manifest,{bootAt=0}={}){
 if(!want||want.provisioningPending||want.humanHold||manifest?.accountFlags?.passwordChangeRequired)return false;
 if (require('../public/login-device-review').applies({...manifest?.accountFlags,stockAccountId:manifest?.stockAccountId,loginFlow:manifest?.loginFlow,provisioningResult:want.provisioningResult})) return false;
 if (want.provisioningResult?.state === 'blocked' && (want.provisioningResult.reason==='device_confirmation' || ['auth_app_no_secret','other_device_no_switch','login_confirmation_limit_reached'].includes(want.provisioningResult.error))) return false;
 const flow=manifest?.loginFlow||{};
 const rescue=admissionRescue(want,manifest,bootAt);
 const freshTechnical=require('./stockProvisionRetry').isTransient(flow.error)&&Number(flow.at)>Number(want.credentialRecoveryFlowAt||0)&&Number(flow.at)>Number(want.provisioningResult?.at||0);
 const checkpointRecovery=want.provisioningResult?.error==='configure_blocked_url_checkpoint'&&Number(want.checkpointRecoveryVersion||0)<1;
 if(Number(want.credentialRecoveryVersion)>=5&&!freshTechnical&&!checkpointRecovery&&!rescue.transport&&!rescue.abandoned)return false;
 const flags=manifest?.accountFlags||{},technicalFlag=require('./loginTechnicalRecovery').eligible(flags)||(flags.loginRequired===true&&require('./stockProvisionRetry').isTransient(manifest?.loginTechnicalRecovery?.previousReason)&&manifest?.loginFlow?.stage!=='verified');
 const budgetFlag=flags.loginRequired===true&&flags.loginRemediateFailedReason==='login_attempt_budget'&&!['password_rejected','credentials_rejected'].includes(flow.stage);
 const interrupted=flags.loginRequired===true&&freshTechnical;
 const result=want.provisioningResult||((technicalFlag||budgetFlag||interrupted||rescue.abandoned)?{state:'failed',error:rescue.abandoned?'cadastro_admission_interrupted':interrupted?flow.error:flags.loginRemediateFailedReason}:null);
 if(!result||!['blocked','failed'].includes(result.state))return false;
 if(['banned','captchaCheckpoint','idVirtus','identityRequired','identitySubmitted','twoFactor','whatsappConfirm','accountCodePhone','accountCodeWhatsapp','accountCodeEmail','marketplaceDisabled','appealSubmitted'].some(k=>flags[k]===true))return false;
 const attempts=Number(flags.loginAttemptCount||0);
 if(attempts>=3)return false;
 const ordinary=result.state==='blocked'&&/^still_login_required:(login_form|login_wall|not_in|trust_device|aymh_continue|password_only|messenger_page_not_available)$/.test(result.error)&&!['password_rejected','credentials_rejected'].includes(flow.stage);
 const oldBudget=result.error==='login_attempt_budget'&&!['password_rejected','credentials_rejected'].includes(flow.stage);
 const legacyIdentity=result.error==='cadastro_account_identity_mismatch'&&String(manifest.expectedFacebookUserId||'')===String(manifest.login||'')&&manifest.expectedFacebookUserIdSource!=='ct_stock';
 const technical=freshTechnical||technicalFlag||(['blocked','failed'].includes(result.state)&&require('./stockProvisionRetry').isTransient(result.error));
 if(!ordinary&&!technical&&!legacyIdentity&&!oldBudget&&!checkpointRecovery&&!rescue.abandoned)return false;
 let identity;try{identity=require('./cadastroIdentity').expected(manifest)}catch{return false}
 return (!!identity||Number(manifest.stockAccountId)>0)&&!!String(manifest.login||manifest.email||manifest.user||manifest.username||'').trim()&&!!String(manifest.password||manifest.pass||'').trim();
}
async function recover({snapshot,read,update,allow=()=>true,audit=()=>{},now=Date.now,bootAt=0}){
 const recovered=[];
 for(const [nome,want]of Object.entries(snapshot?.perfis||{})){
  if(!allow(nome)||!want)continue;
  let manifest;try{manifest=await read(nome);}catch{audit({ts:now(),event:'cadastro_recovery_manifest_unavailable',nome});continue;}
  if(!eligible(want,manifest,{bootAt}))continue;
  let changed=false;
  await update(d=>{const current=d.perfis?.[nome];
   if(!eligible(current,manifest,{bootAt})||JSON.stringify(current.provisioningResult)!==JSON.stringify(want.provisioningResult))return d;
   const {provisioningResult,...keep}=current;
   d.perfis[nome]={...keep,active:false,virtus:'off',provisioningPending:true,provisioningAttempts:0,provisioningNextAt:now(),credentialRecoveryVersion:5,credentialRecoveryFlowAt:Number(manifest.loginFlow?.at||0),credentialRecoveryPreviousResult:provisioningResult||{state:'failed',error:require('./stockProvisionRetry').isTransient(manifest.loginFlow?.error)?manifest.loginFlow.error:manifest.accountFlags?.loginRemediateFailedReason}};
   if(provisioningResult?.error==='configure_blocked_url_checkpoint')d.perfis[nome].checkpointRecoveryVersion=1;
   const rescue=admissionRescue(current,manifest,bootAt);
   if(rescue.transport)d.perfis[nome].cadastroTransportRecoveryVersion=1;
   if(rescue.abandoned)d.perfis[nome].cadastroAdmissionRecoveryAt=Number(manifest.loginFlow.at);
   changed=true;return d;
  });
  if(changed){recovered.push(nome);audit({ts:now(),event:'cadastro_credential_flow_requeued',nome,previousError:want.provisioningResult?.error||manifest.accountFlags?.loginRemediateFailedReason});}
 }
 return recovered;
}
module.exports={eligible,recover};
