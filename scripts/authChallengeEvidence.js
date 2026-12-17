'use strict';
const fs=require('fs'),path=require('path');
const ROOT=path.join(__dirname,'../dados/auth_challenge_evidence');
function fileFor(nome,root=ROOT){
 if(!/^[a-zA-Z0-9_-]{1,180}$/.test(String(nome||'')))throw Error('invalid_evidence_profile');
 return path.join(root,nome+'.json');
}
function read(nome,{root=ROOT}={}){
 try{const file=fileFor(nome,root);if(fs.statSync(file).size>1500000)throw Error('evidence_size_exceeded');return JSON.parse(fs.readFileSync(file,'utf8'))}catch(error){if(error.code==='ENOENT')return null;throw error}
}
function snapshotDocument(){
 const visible=e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>2&&r.height>2&&s.display!=='none'&&s.visibility!=='hidden'};
 const source=document.body;if(!source)return {html:'',text:'',passwordVisible:false};
 const clone=source.cloneNode(true);
 for(const node of clone.querySelectorAll('script,style,noscript,link,meta,iframe,svg,textarea,input[type="hidden"]'))node.remove();
 const allowed=new Set(['role','id','class','type','name','placeholder','disabled','checked','for','alt','aria-label','aria-checked','aria-disabled','aria-hidden','autocomplete','maxlength']);
 for(const node of [clone,...clone.querySelectorAll('*')]){
  for(const attr of [...node.attributes])if(!allowed.has(attr.name))node.removeAttribute(attr.name);
  if(node.tagName==='INPUT'){node.removeAttribute('value');node.value='';}
 }
 return {html:clone.outerHTML.slice(0,100000),text:String(source.innerText||'').slice(0,12000),passwordVisible:[...document.querySelectorAll('input[type="password"]')].some(visible),humanOverlayVisible:!!document.getElementById('ct-human-overlay-host')&&visible(document.getElementById('ct-human-overlay-host'))};
}
async function capture({nome,browser,page,reason,manifest={},root=ROOT,assertHealthy=()=>{}}){
 const target=fileFor(nome,root),roundAt=Number(manifest.manualAuthRecovery?.at)||0;
 const submittedAt=Number(manifest.loginFlow?.submittedAt)||0;
 const current=read(nome,{root});
 if(current?.roundAt===roundAt&&roundAt>0&&current?.reason===reason)return current;
 assertHealthy();
 if(!page){const pages=await browser?.pages();page=pages?.find(p=>/facebook\.com|messenger\.com/.test(p.url()));}
 if(!page||page.isClosed?.())throw Error('evidence_page_unavailable');
 const challenge=await require('./loginChallengeEvidence').read(page);
 const main=await page.evaluate(snapshotDocument),documents=[];
 const safeUrl=raw=>{try{const u=new URL(raw);return {origin:u.origin,path:u.pathname}}catch{return {}}};
 documents.push({...safeUrl(page.url()),main:true,...main});
 for(const frame of (page.frames?.()||[]).slice(0,16)){
  if(frame===page.mainFrame?.())continue;
  const url=safeUrl(frame.url());
  if(!/facebook\.com|fbsbx\.com|google\.com|recaptcha\.net/.test(url.origin||''))continue;
  try{documents.push({...url,main:false,...await frame.evaluate(snapshotDocument)})}catch{}
 }
 assertHealthy();
 let screenshotBase64=null,imageError=null;
 if(main.passwordVisible)imageError='password_form_visible';
 else{
  let overlayStyle=null;
  try{
   // Hide only the local operator panel so its credential text cannot enter
   // the picture. Restore it even when Chrome rejects the screenshot.
   overlayStyle=await page.evaluate(()=>{const e=document.getElementById('ct-human-overlay-host');if(!e)return null;const old=e.getAttribute('style');e.style.setProperty('visibility','hidden','important');return old});
   const jpg=await page.screenshot({type:'jpeg',quality:60,fullPage:false});if(jpg.length<=450000)screenshotBase64=Buffer.from(jpg).toString('base64');else imageError='evidence_image_size_exceeded';
  }finally{if(main.humanOverlayVisible)await page.evaluate(old=>{const e=document.getElementById('ct-human-overlay-host');if(e){if(old===null)e.removeAttribute('style');else e.setAttribute('style',old)}},overlayStyle).catch(()=>{});}
 }
 assertHealthy();
 const out={version:1,nome,at:Date.now(),roundAt,submittedAt,submittedThisRound:submittedAt>0&&submittedAt>=roundAt,verifiedAt:manifest.loginFlow?.verifiedAt||null,reason,challenge,documents,screenshotBase64,imageError,operatorPanelHidden:main.humanOverlayVisible===true};
 const json=JSON.stringify(out);if(Buffer.byteLength(json)>1500000)throw Error('evidence_size_exceeded');
 fs.mkdirSync(root,{recursive:true});
 // Exactly two records per account: current and previous, never an unbounded log.
 if(fs.existsSync(target))fs.copyFileSync(target,target.replace(/\.json$/,'.previous.json'));
 const tmp=target+'.'+process.pid+'.tmp';fs.writeFileSync(tmp,json);fs.renameSync(tmp,target);
 return out;
}
module.exports={capture,read,fileFor,snapshotDocument};
