'use strict';const test=require('node:test'),assert=require('node:assert/strict'),{wait}=require('./virtusInboxReady');
const vm=require('node:vm');
async function domSnapshot(indicators){
 const element=(attrs={},text='Loaded conversation')=>({tagName:'DIV',innerText:text,getAttribute:k=>attrs[k]||null,getBoundingClientRect:()=>({width:100,height:30,top:0,bottom:30,left:0,right:100}),querySelector:()=>({})});
 const link=element({href:'/messages/t/123456789012345/'}),rows=[element()],nodes=indicators.map(a=>element(a));
 const grid=element({'aria-label':'Marketplace'});grid.querySelectorAll=s=>s==='[role="row"]'?rows:s.startsWith('a[href')?[link]:s==='img'?[]:nodes;
 const page={evaluate:fn=>vm.runInNewContext('('+fn.toString()+')()',{document:{querySelectorAll:()=>[grid]},getComputedStyle:()=>({visibility:'visible',display:'block',opacity:'1'}),innerHeight:800,innerWidth:1000})};
 return require('./virtusInboxReady').snapshot(page);
}
test('conversation and menu titles containing Loading or Carregando are not loading indicators',async()=>{
 const result=await domSnapshot([{'aria-label':'Conversa em grupo: Cliente · Loading Assistance for Single Item - Local Service',role:'link'},{'aria-label':'Mais opções para Cliente · Loading Assistance for Single Item - Local Service',role:'button'},{'aria-label':'Conversa: Carregando móveis para apartamento'}]);
 assert.equal(result.ready,true);assert.equal(result.loading,0);assert.equal(result.links,1);
});
test('explicit loading semantics and complete loading labels continue to block readiness',async()=>{
 for(const attributes of [{'aria-busy':'true'},{role:'progressbar'},{'data-visualcompletion':'loading-state'},{'aria-label':'Loading…'},{'aria-label':'Carregando...'},{'aria-label':'Loading your conversations'},{'aria-label':'Carregando as mensagens'}]){
  const result=await domSnapshot([attributes]);assert.equal(result.ready,false,JSON.stringify(attributes));assert.equal(result.reason,'loading');
 }
});
function fixture(probe,network){let now=0;return {probe:()=>probe(now),network:()=>network?network(now):{},clock:()=>now,sleep:async ms=>{now+=ms},timeoutMs:1000,minimumMs:200,stableMs:100,pollMs:50}}
const ready={ready:true,signature:'a',rows:3,links:3,loading:0,unmounted:0};
test('lista pronta ainda respeita tempo mínimo online',async()=>{const r=await wait(fixture(()=>ready));assert.ok(r.waitedMs>=200)});
test('skeleton visível nunca é considerado visita concluída',async()=>{await assert.rejects(wait(fixture(()=>({...ready,ready:false,reason:'rows_unmounted',unmounted:2}))),/not_settled/)});
test('mudança de linhas reinicia a janela de estabilidade',async()=>{const r=await wait({...fixture(now=>({...ready,signature:now<250?'a':'b'})),minimumMs:300,stableMs:150});assert.ok(r.waitedMs>=400)});
test('requisição de mensagens pendente impede liberação aprovada',async()=>{const r=await wait(fixture(()=>ready,now=>({connectedAt:1,lastNetworkAt:2,pending:now<350?1:0})));assert.ok(r.waitedMs>=450)});
test('conteúdo em cache sem evento novo não comprova reconexão da inbox',async()=>{await assert.rejects(wait(fixture(()=>ready,()=>({connectedAt:100,lastNetworkAt:50,pending:0}))),/not_settled/)});
test('fotos pendentes não bloqueiam texto e links carregados',async()=>{const r=await wait(fixture(()=>({...ready,avatarPending:5})));assert.equal(r.avatarPending,5)});
test('lista vazia explicitamente confirmada é válida',async()=>{const r=await wait(fixture(()=>({...ready,links:0,rows:0,empty:true})));assert.equal(r.empty,true)});
test('timeout records whether incomplete loading stayed unchanged',async()=>{
 await assert.rejects(wait(fixture(()=>({...ready,ready:false,reason:'loading',loading:2}))),e=>e.details.unchangedMs>=1000&&e.details.loading===2);
 await assert.rejects(wait(fixture(now=>({...ready,ready:false,reason:'loading',loading:now<800?2:1}))),e=>e.details.unchangedMs<400);
});
