'use strict';
const {AsyncLocalStorage}=require('node:async_hooks');
const scope=new AsyncLocalStorage(),FACTOR=8;
function milliseconds(value){return Math.max(0,Number(value)||0)*FACTOR;}
function guard(){const s=scope.getStore();s?.signal.throwIfAborted();if(s&&Date.now()>=s.deadlineAt)throw Error('city_collector_job_timeout');}
function timeout(value){guard();return Math.max(1,Math.min(milliseconds(value),(scope.getStore()?.deadlineAt??Infinity)-Date.now()));}
async function pause(ms){
 const end=Date.now()+milliseconds(ms);guard();
 if(end>(scope.getStore()?.deadlineAt??Infinity))throw Error('city_collector_budget_insufficient');
 while(Date.now()<end){guard();const delay=Math.min(250,end-Date.now());let timer,abort;
  const signal=scope.getStore()?.signal;
  try{await new Promise((resolve,reject)=>{abort=()=>reject(signal.reason);timer=setTimeout(resolve,delay);signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();});}
  finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);}
 }guard();
}
async function run(timeoutMs,action){
 const controller=new AbortController(),deadlineAt=Date.now()+timeoutMs;let timer;
 try{return await scope.run({signal:controller.signal,deadlineAt},()=>Promise.race([
  Promise.resolve().then(()=>action(controller.signal)),
  new Promise((_,reject)=>{timer=setTimeout(()=>{const e=Error('city_collector_job_timeout');controller.abort(e);reject(e);},timeoutMs);})
 ]));}finally{clearTimeout(timer);controller.abort(Error('city_collector_job_finished'));}
}
module.exports={FACTOR,milliseconds,guard,timeout,pause,run};
