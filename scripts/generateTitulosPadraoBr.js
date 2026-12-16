'use strict';

// A seleção de referência é parte do sorteio reproduzível. Somente o lote completo é publicado.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { matrizes } = require('./titulosPadraoBr.matrizes.json');
const ratios = { frete:46, mudanca:45, carreto:9 };
const maxLength = 70;
const limit = 100000;
const additions = {
  items: ['Geladeira','Fogão','Máquina de Lavar','Guarda Roupa','Mesa','Cadeiras',
    'Televisão','Freezer','Estante','Rack','Cômoda','Berço','Escritório','Equipamentos',
    'Mercadorias','Bagagem','Malas','Bicicleta','Moto','Materiais','Ferramentas'],
  vehicles: ['Fiorino','Kombi','Van','Van Utilitária','Caminhão Baú','Caminhão Aberto',
    'Pick Up','Carretinha','Utilitário Fechado'],
  places: ['Loja de Móveis','Loja de Eletrodomésticos','Depósito','Home Center',
    'Transportadora','Comércio','Empresa','Escritório','Condomínio','Apartamento','Casa']
};
const cargo = [...new Set(['Guarda Roupa','Sofá','Cama','Armário','Colchão','Poltrona','Móveis','Eletrodomésticos',
  'Caixas',...additions.items,'Micro Ondas'])];
const vehicles = ['Caminhonete Particular','Caminhonete Aberta','Caminhão Baú Pequeno',
  'Caminhão Pequeno','Utilitário Particular','Utilitário Espaçoso',...additions.vehicles];
const places = ['Loja',...additions.places];

const carriers = [...vehicles,'Utilitário','Caminhonete'];
const shipping = ['Frete','Frete Rápido','Frete Express'];
const plain = text => text.toLowerCase().normalize('NFD').replace(/\p{M}/gu,'');
const titleCase = text => text.toLowerCase().split(' ').map(s=>s[0].toUpperCase()+s.slice(1)).join(' ');
const block = /\b(?:fretes|mudancas|carretos|furgao|regiao|entrega de loja|preco justo|valor acessivel|promocao|barato|imbativel|garantido|seguranca|profissional|qualidade|orcamento|gratis|imediato|urgente)\b/;
const negative = new Set([
  'Frete para Compras e Encomendas','Frete de Compras e Caixas','Coleta e Frete de Compras',
  'Transporte e Mudança de Móveis','Frete de Móveis e Caixas','Frete de Caixas e Volumes',
  'Frete de Geladeira e Fogão','Frete Express de Geladeira com Furgão Particular',
  'Frete de Encomendas e Caixas','Frete para Retirada de Móveis','Frete Rápido para Entrega',
  'Caminhão Baú para Mudança Residencial','Coleta e Carreto de Volumes','Frete para Entrega de Loja'
].map(plain));
const sources = new Map(Object.entries(matrizes).map(([id,t])=>[t.toLowerCase(),id]));
const families = Object.keys(ratios);

function acceptable(text) {
  if (text.length>maxLength || !/^\p{L}+(?: \p{L}+)*$/u.test(text)) return false;
  const key = plain(text);
  const words = key.split(' ');
  return words.length === new Set(words).size && !block.test(key) && !negative.has(key)
    && (key.match(/\b(?:frete|mudanca|carreto)\b/g)||[]).length===1;
}

function loads() {
  const result = cargo.map(x=>[x]);
  for (let i=0;i<cargo.length;i++) {
    for (let j=i+1;j<cargo.length;j++) {
      const pair=[cargo[i],cargo[j]];
      // Escritório identifica uma mudança completa ou um local. Malas e bagagem se sobrepõem.
      if (pair.includes('Escritório') || (pair.includes('Malas') && pair.includes('Bagagem'))) continue;
      result.push(pair);
    }
  }
  return result;
}

function enumerate() {
  const pool=new Map();
  // A única diferença entre as versões é a ordem dos dois itens.
  function insert(group,source,action,items,ending='',reverse=false) {
    if (!items.length || items.length>2 || !matrizes[source]) throw Error('Estrutura inválida');
    const text = action+items.join(' e ')+ending;
    if (!acceptable(text)) return;
    const key = plain(text);
    if (pool.has(key)) return;
    const exact = sources.get(text.toLowerCase());
    pool.set(key,{text,group,source:exact||source,exact:!!exact,reverse,
      items,action,ending});
  }
  function make(items,reverse) {
    const put=(g,s,p,e='')=>insert(g,s,p,items,e,reverse);
    const office=items.includes('Escritório');
    if (!office) {
      for (const f of shipping) {
        put('frete','B3.01',f+' para ');
        put('frete','B4.06',f+' de ');
        put('frete','B3.03',f+' para Retirada de ');
        put('frete','B3.04',f+' para Entrega de ');
        for (const place of places) {
          put('frete','B3.07',f+' para Retirada de ',' em '+place);
        }
      }
      put('frete','B4.02','Retirada e Frete de ');
      put('frete','B4.03','Entrega e Frete de ');
      put('frete','B4.08','Frete e Entrega de ');
    }
    put('mudanca','B4.09','Mudança de ');
    put('mudanca','B4.16','Coleta e Mudança de ');
    for (const vehicle of vehicles) {
      put('mudanca','B4.11','Mudança de ',' com '+vehicle);
      if (!office) put('mudanca','B3.18','Mudança Residencial de ',' com '+vehicle);
    }
    if (!office) {
      put('carreto','B3.19','Carreto de ');
      put('carreto','B4.22','Transporte e Carreto de ');
      for (const vehicle of carriers) put('carreto','B3.25','Carreto de ',' com '+vehicle);
    }
  }
  for (const items of loads()) {
    make(items,false);
    if (items.length===2) make(items.slice().reverse(),true);
  }
  // Compras é a própria carga. Não prefixar nomes de produtos com "Compras de".
  for (const f of shipping) {
    for (const place of places.filter(p=>/^(?:Loja|Home Center|Comércio|Depósito)/.test(p))) insert('frete','B3.07',f+' para ',['Compras'],' em '+place);
    for (const [src,prep,end] of [['B3.02',' para ',''],['B3.01',' para ',' do Marketplace'],
      ['B3.03',' para Retirada de ',''],['B3.04',' para Entrega de ',''],['B3.08',' de ',' do Dia']]) {
      insert('frete',src,f+prep,['Compras'],end);
    }
  }
  insert('frete','B4.02','Retirada e Frete de ',['Compras']);
  insert('frete','B4.08','Frete e Entrega de ',['Compras']);
  insert('frete','B3.06','Frete Rápido de ',['Compras','Encomendas']);
  insert('frete','B3.09','Frete de ',['Compras','Volumes']);
  for (const items of [['Casa'],['Apartamento'],['Casa','Apartamento'],['Cômodos','Móveis'],
    ['Casa','Móveis'],['Apartamento','Móveis']]) {
    insert('mudanca','B4.09','Mudança de ',items);
    for (const v of vehicles.filter(v=>v.startsWith('Caminhão')))
      insert('mudanca','B4.11','Mudança de ',items,' com '+v);
  }
  return pool;
}

function randomize(seed) {
  let state=seed>>>0;
  return a=>{
    for (let i=a.length-1;i>0;i--) {
      state=(state+0x6D2B79F5)>>>0;
      let x=Math.imul(state^(state>>>15),1|state);
      x^=x+Math.imul(x^(x>>>7),61|x);
      const j=Math.floor(((x^(x>>>14))>>>0)*(i+1)/4294967296);
      [a[i],a[j]]=[a[j],a[i]];
    }
    return a;
  };
}

function select(pool,allowReverse,previous,seed) {
  const mix=randomize(seed);
  const retained=new Set(previous.map(r=>r.text));
  const valid=[...pool.values()].filter(r=>allowReverse||!r.reverse);
  const eligible=Object.fromEntries(families.map(g=>[g,valid.filter(r=>r.group===g)]));
  const available=Object.fromEntries(families.map(g=>[g,eligible[g].length]));
  const units=Math.min(limit/100,...families.map(g=>Math.floor(available[g]/ratios[g])));
  const counts=Object.fromEntries(families.map(g=>[g,ratios[g]*units]));
  const result=previous.slice();
  for (const g of families) {
    const existing=previous.filter(r=>r.group===g);
    const fresh=eligible[g].filter(r=>!retained.has(r.text));
    const chosen=fresh.filter(r=>r.exact);
    const count=counts[g]-existing.length;
    if (count<chosen.length) throw Error('Cota abaixo da reserva de originais');
    // Esgotar as alternativas com o par em ordem única antes de aceitar inversões.
    for (const reverse of [false,true]) {
      if (chosen.length===count) break;
      const buckets=new Map();
      for (const row of mix(fresh.filter(r=>!r.exact&&r.reverse===reverse))) {
        const k=row.action+'|'+row.ending;
        if (!buckets.has(k)) buckets.set(k,[]);
        buckets.get(k).push(row);
      }
      while (chosen.length<count && buckets.size) {
        for (const [k,bag] of buckets) {
          chosen.push(bag.pop());
          if (!bag.length) buckets.delete(k);
          if (chosen.length===count) break;
        }
      }
    }
    if (chosen.length!==count) throw Error('Cota não preenchida');
    const small=Math.round(counts[g]*.20)-existing.filter(r=>r.title===r.title.toLowerCase()).length;
    if (small<0 || small>chosen.length) throw Error('Cota de minúsculas inválida');
    mix(chosen).forEach((r,i)=>result.push({...r,title:i<small?r.text.toLowerCase():titleCase(r.text)}));
  }
  if (result.length!==100*units || new Set(result.map(r=>plain(r.title))).size!==result.length ||
      result.filter(r=>r.title===r.title.toLowerCase()).length*5!==result.length)
    throw Error('Falha de volume, unicidade ou caixa');
  return {allowReverse,available,counts,rows:mix(result)};
}

function buildBoth(seed=20261216) {
  const pool=enumerate();
  const single=select(pool,false,[],seed);
  const full=select(pool,true,single.rows,seed+1);
  return [single, full];
}

const OUTPUT=path.join(__dirname,'..','dados','titulospadraobr.json');
function build() { return buildBoth()[1].rows.map(r=>r.title); }
function writeCatalog() {
  const titles=build();
  const raw='[\n'+titles.map(t=>JSON.stringify(t)).join(',\n')+'\n]\n';
  const sha256=createHash('sha256').update(raw).digest('hex');
  const { COUNT, DIGEST }=require('./itemTitleCatalog');
  if (titles.length!==COUNT || sha256!==DIGEST) throw Error('catalog_integrity_failed');
  const tmp=OUTPUT+'.'+process.pid+'.tmp';
  const fd=fs.openSync(tmp,'wx');
  try {
    try {fs.writeFileSync(fd,raw,'utf8');fs.fsyncSync(fd);}
    finally {fs.closeSync(fd);}
    fs.renameSync(tmp,OUTPUT);
  } finally { if(fs.existsSync(tmp)) fs.unlinkSync(tmp); }
  return {file:OUTPUT,count:titles.length,sha256};
}

module.exports={build,buildBoth,writeCatalog,OUTPUT,acceptable,enumerate,maxLength,additions,cargo,vehicles};
if (require.main===module) console.log(writeCatalog());
