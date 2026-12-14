'use strict';

// One active collector per worker, with a persistent directory owned by its
// account. Switching accounts closes the previous context before opening one.
function create({factory,maxPending=64}) {
  let chain=Promise.resolve(),active=null,owner=null,closed=false,pending=0;
  const collectCityFromItemLink=args=>{
    const name=String(args?.account_login||'').trim();
    if(!/^[a-z0-9_-]+$/i.test(name))return Promise.reject(Error('city_collector_account_required'));
    if(closed)return Promise.reject(Error('city_collector_closed'));
    if(pending>=maxPending)return Promise.reject(Error('city_collector_queue_busy'));
    pending++;
    const job=chain.then(async()=>{
      if(owner!==name){
        if(active)await active.shutdown();
        active=null;owner=null;
        const next=await factory(name);active=next;owner=name;
      }
      return active.collectCityFromItemLink(args);
    }).finally(()=>pending--);
    chain=job.catch(()=>{});
    return job;
  };
  return {collectCityFromItemLink,getQueueMeta:()=>({...(active?.getQueueMeta?.()||{}),account:owner,pending,maxPending}),
    async shutdown(){closed=true;await chain;if(active)await active.shutdown();active=null;owner=null;}};
}
module.exports={create};
