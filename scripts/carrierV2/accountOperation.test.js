'use strict';
require('node:test')('Index restart reconciles the exact saved operation without replaying business or erasing uncertainty',async()=>{
 const crypto=require('node:crypto'),{reconcileExisting}=require('./accountOperation'),f=fixture(),id=crypto.randomUUID(),file=path.join(f.root,crypto.createHash('sha256').update('fixture\0virtus_reply').digest('hex')+'.json'),requests=[];
 const original={operationId:id,edgeGeneration:crypto.randomUUID(),phase:'active',result:'unknown',sent:true};fs.writeFileSync(file,JSON.stringify(original));let terminal=false;
 class Client{async request(url,body){requests.push({url,body});return body?{state:'releasing',releaseAccepted:true}:{state:terminal?'released':'active',leaseId:'fixture',leaseGeneration:1,carrierGeneration:'fixture'}}}
 try{
  const opts={nome:'fixture',purpose:'virtus',intent:'reply',operationId:id,root:f.root,Client,config:{}};
  const receipt=await reconcileExisting({...opts,release:true});assert.equal(receipt.releaseAccepted,true);assert.equal(receipt.closed,false);assert.equal(requests[1].body.businessResult,'unknown');
  terminal=true;assert.equal((await reconcileExisting(opts)).closed,true);const saved=JSON.parse(fs.readFileSync(file));assert.equal(saved.phase,'closed');assert.equal(saved.result,'unknown');
  await assert.rejects(reconcileExisting({...opts,operationId:crypto.randomUUID()}),/identity_mismatch/);assert.equal(requests.some(r=>/side-effect|ready/.test(r.url)),false);
 }finally{fs.rmSync(f.root,{recursive:true,force:true})}
});
require('node:test')('CT release receipt frees local work but next operation waits for actual remote closure',async()=>{
 const f=fixture();let reads=0,waits=0;
 class Client extends f.Client{
  async release(op,result){await super.release(op,result);return {state:'releasing',releaseAccepted:true,releaseOperationId:op.operationId}}
  async request(){reads++;return {state:reads===1?'releasing':'released'}}
  async wait(){waits++}
 }
 try{
  const first=await begin({nome:'fixture',purpose:'publish',...f,Client});await first.possibleSideEffect();first.confirm();await first.close();
  const journal=fs.readdirSync(f.root).find(n=>n.endsWith('.json'));assert.equal(JSON.parse(fs.readFileSync(path.join(f.root,journal))).phase,'release_requested');
  const next=await begin({nome:'fixture',purpose:'publish',...f,Client});assert.equal(reads,2);assert.equal(waits,1);assert.notEqual(next.operationId,first.operationId);assert.equal(f.events.filter(e=>e==='possible').length,1);await next.close();
 }finally{fs.rmSync(f.root,{recursive:true,force:true})}
});
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{begin}=require('./accountOperation'),clock=require('./clock');
test('posting, renewal, identity and signup persist increasing sequences and recover retired closure without replay',async()=>{
 for(const purpose of ['publish','renew','id','provision']){const f=fixture(),observed=[];class Client extends f.Client{async capabilities(){return{accountProvision:true}}async acquire(r){observed.push(r.operationSequence);return super.acquire(r)}}
 try{const first=await begin({nome:'fixture',purpose,authenticationRecovery:purpose==='provision',...f,Client});await first.possibleSideEffect();await first.close();const next=await begin({nome:'fixture',purpose,authenticationRecovery:purpose==='provision',...f,Client});await next.close();assert.deepEqual(observed,[1,2]);}finally{fs.rmSync(f.root,{recursive:true,force:true})}}
 const {read}=require('./operationStatus');for(const type of ['publish','renew','identity','provision']){const row={type,nome:'account',operationId:'saved',operationSequence:3};const client={async request(url,body){if(!body)throw Error('operation_not_found');assert.equal(body.type,type);assert.equal(body.intent,'');return{operationId:'saved',state:'expired',retired:true,retiredThrough:9,businessResult:'unknown'}}};assert.equal((await read(client,row)).businessResult,'unknown');assert.equal(row.sequenceFloor,9)}
});
function fixture(){const root=fs.mkdtempSync(path.join(os.tmpdir(),'cp2-account-')),events=[],config={eligiblePhoneIds:['p003'],heartbeatMs:15};class Client{
 async acquire(request){events.push('acquire');this.id=request.operationId;request.onWait({state:'queued'});if(!await request.isReady())throw Error('context_lost');return {status:{leaseId:'l',leaseGeneration:1,carrierGeneration:'g'},result:'not_started'}}
 async openRoute(){events.push('route');return {port:40000}}
 async possibleSideEffect(){const row=JSON.parse(fs.readFileSync(path.join(root,fs.readdirSync(root).find(n=>n.endsWith('.json')))));assert.equal(row.sent,true);events.push('possible')}
 async release(op,result){events.push('release:'+result);return {state:'released'}}
 async request(){events.push('reconcile');return {state:'released'}}
 }return {root,events,config,Client}}

test('resource failure diagnostics remain visible and durable without declaring a healthy route offline',async()=>{
 const f=fixture();
 class Client extends f.Client{async openRoute(op){require('./routeHealth').flowError(op,Error('upstream_closed_during_write'),{closed:false},123);return super.openRoute(op)}}
 try{
  const operation=await begin({nome:'fixture',purpose:'publish',...f,Client});
  assert.equal(operation.snapshot().healthy,true);assert.equal(operation.snapshot().routeHealth.flowErrors,1);
  await operation.close();
  const file=fs.readdirSync(f.root).find(n=>n.endsWith('.json')),saved=JSON.parse(fs.readFileSync(path.join(f.root,file)));
  assert.equal(saved.routeHealth.lastFlowError.code,'upstream_closed_during_write');assert.equal(saved.routeHealth.transportError,null);
 }finally{fs.rmSync(f.root,{recursive:true,force:true})}
});

test('one publish lease retains independent uncertainty for a later identity stage',async()=>{
 const f=fixture();try{
  const operation=await begin({nome:'stage-fixture',purpose:'publish',...f});
  await operation.possibleSideEffect();operation.confirm();
  await operation.possibleSideEffect('identity');
  const state=operation.snapshot();assert.equal(state.result,'unknown');assert.equal(state.stages.publish.state,'confirmed');assert.equal(state.stages.identity.state,'unknown');
  await operation.possibleSideEffect('renew');operation.confirm('renew');
  assert.equal(operation.snapshot().stages.identity.state,'unknown');
  assert.equal(operation.snapshot().stages.renew.state,'confirmed');
  assert.equal(operation.snapshot().result,'unknown');
  await operation.close();assert.equal(f.events.filter(x=>x==='acquire').length,1);assert.equal(f.events.at(-1),'release:unknown');
 }finally{fs.rmSync(f.root,{recursive:true,force:true})}
});
test('operação persistida antes do envio; confirmação real fecha e permite execução seguinte',async()=>{
 const f=fixture();try{const h=await begin({nome:'fixture',purpose:'publish',...f});assert.equal(h.hop.port,40000);await h.possibleSideEffect();h.confirm();await h.close();assert.deepEqual(f.events,['acquire','route','possible','release:confirmed']);const next=await begin({nome:'fixture',purpose:'publish',...f});assert.notEqual(h.operationId,next.operationId);await next.close();assert.ok(fs.readdirSync(f.root).some(n=>n.endsWith('.history')))}finally{fs.rmSync(f.root,{recursive:true,force:true})}
});
test('nova tentativa de negócio começa após fechamento e preserva o erro anterior',async()=>{
 for(const purpose of ['publish','id','renew']){
  const f=fixture();try{
   const h=await begin({nome:'fixture',purpose,...f});await h.possibleSideEffect();await h.close();
   const next=await begin({nome:'fixture',purpose,...f});assert.notEqual(next.operationId,h.operationId);
   assert.equal(f.events.filter(e=>e==='acquire').length,2);assert.equal(f.events.filter(e=>e==='possible').length,1);
   const archive=fs.readdirSync(f.root).find(n=>n.endsWith('.history')),old=JSON.parse(fs.readFileSync(path.join(f.root,archive)));
   assert.equal(old.sent,true);assert.equal(old.result,'unknown');assert.equal(old.operationId,h.operationId);
   await next.close();
  }finally{fs.rmSync(f.root,{recursive:true,force:true})}
 }
});
test('mesma conta/fluxo não ganha outra operação concorrente; preparo sem envio fecha not_started',async()=>{
 const f=fixture();try{const h=await begin({nome:'fixture',purpose:'renew',...f});await assert.rejects(begin({nome:'fixture',purpose:'renew',...f}),/operation_busy/);await h.close();assert.ok(f.events.includes('release:not_started'))}finally{fs.rmSync(f.root,{recursive:true,force:true})}
});
test('old closed business history does not require the authority to retain that operation forever',async()=>{
 const f=fixture();class Client extends f.Client{async request(){throw Error('operation_not_found')}}
 try{const first=await begin({nome:'fixture',purpose:'publish',...f,Client});await first.possibleSideEffect();await first.close();
  const next=await begin({nome:'fixture',purpose:'publish',...f,Client});assert.notEqual(next.operationId,first.operationId);await next.close();
 }finally{fs.rmSync(f.root,{recursive:true,force:true})}
});
test('uncertain abandoned publish is closed by exact identity and then gets a new attempt',async()=>{
 const crypto=require('crypto'),f=fixture(),old={version:1,nome:'fixture',type:'publish',operationId:crypto.randomUUID(),edgeGeneration:crypto.randomUUID(),phase:'active',sent:true,result:'unknown',at:1};
 const file=path.join(f.root,crypto.createHash('sha256').update('fixture\0publish').digest('hex')+'.json');fs.writeFileSync(file,JSON.stringify(old));let closed=false;
 class Client extends f.Client{async request(){return {state:closed?'released':'active',leaseId:'previous',leaseGeneration:4,carrierGeneration:'generation'}}
  async controlRequest(url,body){assert.equal(url,'/'+old.operationId+'/cancel');assert.equal(body.businessResult,'unknown');assert.equal(body.leaseId,'previous');closed=true;return{state:'released'}}
  async acquire(request){assert(closed);assert.notEqual(request.operationId,old.operationId);return super.acquire(request)}
 }
 try{const next=await begin({nome:'fixture',purpose:'publish',...f,Client});assert.equal(JSON.parse(fs.readFileSync(file+'.'+old.operationId+'.history')).result,'unknown');await next.close()}
 finally{fs.rmSync(f.root,{recursive:true,force:true})}
});
test('relógio exclui espera da fila e mantém isolamento entre fluxos',async()=>{
 await clock.run(async()=>{assert.equal(clock.effective(100),100);clock.addWait(500);assert.equal(clock.effective(100),600);await clock.run(async()=>assert.equal(clock.effective(100),100));assert.equal(clock.effective(100),600)});assert.equal(clock.effective(100),100);
});
test('oferta expirada antes de ativar é reconciliada e refeita sem erro de conta ou replay',async()=>{
 const f=fixture();let attempt=0;class Client extends f.Client{async acquire(request){if(++attempt===1)throw Error('offer_not_ready');return super.acquire(request)}}
 try{const h=await begin({nome:'fixture',purpose:'renew',...f,Client});assert.equal(attempt,2);assert.ok(f.events.includes('reconcile'));await h.close();assert.equal(f.events.includes('possible'),false)}finally{fs.rmSync(f.root,{recursive:true,force:true})}
});

function pendingJournal(f,patch={}){const crypto=require('node:crypto'),row={version:1,nome:'fixture',type:'renew',operationId:crypto.randomUUID(),edgeGeneration:crypto.randomUUID(),phase:'queued',sent:false,result:'not_started',at:Date.now(),...patch};const file=path.join(f.root,crypto.createHash('sha256').update('fixture\0renew').digest('hex')+'.json');fs.writeFileSync(file,JSON.stringify(row));return {file,row}}
test('pedido nunca recebido durante indisponibilidade retoma mesmo ID sem repetir negócio',async()=>{
 const f=fixture(),prior=pendingJournal(f);let id;class Client extends f.Client{async request(){throw Error('operation_not_found')}async acquire(request){id=request.operationId;return super.acquire(request)}}
 try{const h=await begin({nome:'fixture',purpose:'renew',...f,Client});assert.equal(id,prior.row.operationId);assert.equal(h.operationId,prior.row.operationId);assert.equal(JSON.parse(fs.readFileSync(prior.file)).edgeGeneration,prior.row.edgeGeneration);assert.equal(f.events.includes('possible'),false);await h.close()}finally{fs.rmSync(f.root,{recursive:true,force:true})}
});
test('ausência no CT não autoriza refazer operação previamente ativada ou com lease',async()=>{
 for(const patch of [{phase:'active'},{lease:{leaseId:'previous'}},{sent:true,result:'unknown'}]){const f=fixture();pendingJournal(f,patch);class Client extends f.Client{async request(){throw Error('operation_not_found')}}try{await assert.rejects(begin({nome:'fixture',purpose:'renew',...f,Client}),/operation_not_found|unknown_requires_review/);assert.equal(f.events.includes('acquire'),false)}finally{fs.rmSync(f.root,{recursive:true,force:true})}}
});

test('observação de transporte encerrado preserva unknown e recusa qualquer novo efeito',async()=>{
 const crypto=require('node:crypto'),f=fixture(),old={version:1,nome:'fixture',type:'virtus',intent:'engaged',operationSequence:7,operationId:crypto.randomUUID(),edgeGeneration:crypto.randomUUID(),phase:'closed',sent:true,result:'unknown',lease:{leaseId:'old'},at:Date.now()};const file=path.join(f.root,crypto.createHash('sha256').update('fixture\0virtus_observe').digest('hex')+'.json');fs.writeFileSync(file,JSON.stringify(old));let observedSequence;
 class Client extends f.Client{async capabilities(){return {virtusTurns:true,rotation:{version:1}}}async request(){return {state:'released',businessResult:'unknown'}}async acquire(request){observedSequence=request.operationSequence;return super.acquire(request)}}
 try{const h=await begin({nome:'fixture',purpose:'virtus',intent:'warm',observationRecovery:true,...f,Client,Ledger:{accountBlocked:()=>true}});assert.equal(observedSequence,8);assert.equal(h.snapshot().reconciliationOnly,true);await assert.rejects(h.possibleSideEffect(),/readonly_effect_refused/);assert.equal(f.events.includes('possible'),false);assert.ok(fs.readdirSync(f.root).some(n=>n.endsWith('.history')));const archive=fs.readdirSync(f.root).find(n=>n.endsWith('.history'));assert.equal(JSON.parse(fs.readFileSync(path.join(f.root,archive))).result,'unknown');await h.close()}finally{fs.rmSync(f.root,{recursive:true,force:true})}
});
test('observação incerta não contorna transporte ativo nem ausência de barreira durável',async()=>{
 const crypto=require('node:crypto');for(const blocked of [true,false]){const f=fixture(),old={nome:'fixture',operationSequence:1,operationId:crypto.randomUUID(),edgeGeneration:crypto.randomUUID(),phase:'closed',sent:true,result:'unknown'};fs.writeFileSync(path.join(f.root,crypto.createHash('sha256').update('fixture\0virtus_observe').digest('hex')+'.json'),JSON.stringify(old));class Client extends f.Client{async capabilities(){return {virtusTurns:true,rotation:{version:1}}}async request(){return {state:'active'}}}try{await assert.rejects(begin({nome:'fixture',purpose:'virtus',observationRecovery:true,...f,Client,Ledger:{accountBlocked:()=>blocked}}),/transport_not_closed|unknown_requires_review/);assert.equal(f.events.includes('acquire'),false)}finally{fs.rmSync(f.root,{recursive:true,force:true})}}
});

test('resposta nova usa transporte encerrado anterior com isolamento durável por mensagem',async()=>{
 const crypto=require('node:crypto'),f=fixture(),old={version:1,nome:'fixture',type:'virtus',intent:'reply',operationSequence:4,operationId:crypto.randomUUID(),edgeGeneration:crypto.randomUUID(),phase:'closed',sent:true,result:'unknown',at:Date.now()};const file=path.join(f.root,crypto.createHash('sha256').update('fixture\0virtus_reply').digest('hex')+'.json');fs.writeFileSync(file,JSON.stringify(old));class Client extends f.Client{async capabilities(){return {virtusTurns:true,rotation:{version:1}}}async request(){return {state:'released'}}}
 try{const h=await begin({nome:'fixture',purpose:'virtus',intent:'reply',...f,Client,Ledger:{accountBlocked:()=>true}});assert.notEqual(h.operationId,old.operationId);assert.equal(h.snapshot().reconciliationOnly,false);await h.possibleSideEffect();h.confirm();await h.close();const archive=fs.readdirSync(f.root).find(n=>n.endsWith('.history'));assert.equal(JSON.parse(fs.readFileSync(path.join(f.root,archive))).result,'unknown')}finally{fs.rmSync(f.root,{recursive:true,force:true})}
});

test('crash após efeito não prende Virtus quando CT já encerrou transporte, sem apagar unknown',async()=>{
 const crypto=require('node:crypto');for(const state of ['active','released']){const f=fixture(),old={version:1,nome:'fixture',type:'virtus',intent:'reply',operationSequence:8,operationId:crypto.randomUUID(),edgeGeneration:crypto.randomUUID(),phase:'active',sent:true,result:'unknown',at:Date.now()};const file=path.join(f.root,crypto.createHash('sha256').update('fixture\0virtus_reply').digest('hex')+'.json');fs.writeFileSync(file,JSON.stringify(old));class Client extends f.Client{async capabilities(){return {virtusTurns:true,rotation:{version:1}}}async request(){return {state}}}
 try{if(state==='active'){await assert.rejects(begin({nome:'fixture',purpose:'virtus',intent:'reply',messageIsolation:true,...f,Client,Ledger:{accountBlocked:()=>false}}),/transport_not_closed/);assert.equal(f.events.includes('acquire'),false)}else{const h=await begin({nome:'fixture',purpose:'virtus',intent:'reply',messageIsolation:true,...f,Client,Ledger:{accountBlocked:()=>false}});assert.notEqual(h.operationId,old.operationId);await h.close();const archive=fs.readdirSync(f.root).find(n=>n.endsWith('.history'));assert.equal(JSON.parse(fs.readFileSync(path.join(f.root,archive))).result,'unknown')}}finally{fs.rmSync(f.root,{recursive:true,force:true})}}
});

test('cadastro retomado preserva histórico de autenticação e só abre após transporte anterior terminal',async()=>{
 const crypto=require('node:crypto');for(const terminal of [false,true]){const f=fixture(),old={version:1,nome:'fixture',type:'provision',operationId:crypto.randomUUID(),edgeGeneration:crypto.randomUUID(),phase:'active',sent:true,result:'unknown',at:Date.now()};const file=path.join(f.root,crypto.createHash('sha256').update('fixture\0provision').digest('hex')+'.json');fs.writeFileSync(file,JSON.stringify(old));class Client extends f.Client{async capabilities(){return {accountProvision:true}}async request(){return {state:terminal?'released':'active'}}}
 try{if(!terminal){await assert.rejects(begin({nome:'fixture',purpose:'provision',authenticationRecovery:true,...f,Client}),/previous_identity_missing/);assert.equal(f.events.includes('acquire'),false)}else{const h=await begin({nome:'fixture',purpose:'provision',authenticationRecovery:true,...f,Client});assert.notEqual(h.operationId,old.operationId);const archive=fs.readdirSync(f.root).find(n=>n.endsWith('.history'));assert.equal(JSON.parse(fs.readFileSync(path.join(f.root,archive))).result,'unknown');await h.close()}}finally{fs.rmSync(f.root,{recursive:true,force:true})}}
});
test('cadastro cancela lease abandonado, confirma fechamento e preserva histórico antes de nova autenticação',async()=>{
 const crypto=require('node:crypto'),f=fixture(),old={version:1,nome:'fixture',type:'provision',operationId:crypto.randomUUID(),edgeGeneration:crypto.randomUUID(),phase:'active',sent:true,result:'unknown',at:Date.now()};
 const file=path.join(f.root,crypto.createHash('sha256').update('fixture\0provision').digest('hex')+'.json');fs.writeFileSync(file,JSON.stringify(old));let closed=false;
 class Client extends f.Client{
  async capabilities(){return {accountProvision:true}}
  async request(){return closed?{state:'unknown'}:{state:'active',leaseId:'lease',leaseGeneration:1,carrierGeneration:'generation'}}
  async controlRequest(path,body){assert.equal(path,'/'+old.operationId+'/cancel');assert.equal(body.businessResult,'unknown');closed=true;return {state:'unknown'}}
  async acquire(r){assert.equal(closed,true);return super.acquire(r)}
 }
 try{const h=await begin({nome:'fixture',purpose:'provision',authenticationRecovery:true,...f,Client});assert.notEqual(h.operationId,old.operationId);assert.equal(JSON.parse(fs.readFileSync(file+'.'+old.operationId+'.history')).result,'unknown');await h.close()}finally{fs.rmSync(f.root,{recursive:true,force:true})}
});

test('compacted exact Virtus release recovers with authority proof and advances sequence without replay',async()=>{
 const f=fixture(),prior=pendingJournal(f,{type:'virtus',intent:'warm',operationSequence:2,phase:'release_requested',lease:{leaseId:'old'}});const crypto=require('crypto'),file=path.join(f.root,crypto.createHash('sha256').update('fixture\0virtus_observe').digest('hex')+'.json');fs.renameSync(prior.file,file);let seq;
 class Client extends f.Client{async capabilities(){return {virtusTurns:true,rotation:{version:1}}}async request(url,body){if(url.endsWith('/recovery-status')){assert.equal(body.operationSequence,2);return {operationId:prior.row.operationId,state:'expired',retired:true,retiredThrough:7}}throw Error('operation_not_found')}async acquire(r){seq=r.operationSequence;return super.acquire(r)}}
 try{const h=await begin({nome:'fixture',purpose:'virtus',intent:'warm',...f,Client});assert.equal(seq,8);assert.notEqual(h.operationId,prior.row.operationId);assert.equal(f.events.includes('possible'),false);await h.close()}finally{fs.rmSync(f.root,{recursive:true,force:true})}
});
test('rejected sequence rebases only with authoritative proof and never retries business',async()=>{
 const f=fixture();let count=0;class Client extends f.Client{async capabilities(){return {virtusTurns:true,rotation:{version:1}}}async acquire(r){this.r=r;if(++count===1)throw Error('operation_sequence_retired');assert.equal(r.operationSequence,11);return super.acquire(r)}async request(url,body){assert.ok(url.endsWith('/recovery-status'));return {operationId:this.r.operationId,state:'expired',retired:true,retiredThrough:10}}}
 try{const h=await begin({nome:'fixture',purpose:'virtus',intent:'warm',...f,Client});assert.equal(count,2);assert.equal(f.events.includes('possible'),false);await h.close()}finally{fs.rmSync(f.root,{recursive:true,force:true})}
});
