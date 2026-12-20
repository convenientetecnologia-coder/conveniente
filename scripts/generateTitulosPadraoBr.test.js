'use strict';
const { test }=require('node:test');
const assert=require('node:assert/strict');
const {buildBoth,acceptable,additions,maxLength}=require('./generateTitulosPadraoBr');
const {matrizes}=require('./titulosPadraoBr.matrizes.json');
const key=t=>t.toLowerCase().normalize('NFD').replace(/\p{M}/gu,'');
const [single,full]=buildBoth();

for (const pack of [single,full]) test('auditoria completa '+(pack.allowReverse?'com inversão':'sem inversão'),()=>{
  const seen=new Set(), pairs=new Set(), terms=new Set(), counts={frete:0,mudanca:0,carreto:0};
  let lower=0, inverted=0, exact=0;
  for(const r of pack.rows) {
    const t=r.title;
    assert.ok(matrizes[r.source]);
    assert.equal(t.toLowerCase(),(r.action+r.items.join(' e ')+r.ending).toLowerCase());
    assert.ok(t.length<=maxLength);
    assert.match(t,/^\p{L}+(?: \p{L}+)*$/u);
    const norm=key(t);
    const words=norm.split(' ');
    assert.equal(new Set(words).size,words.length,t);
    assert.ok(!seen.has(norm),t);
    seen.add(norm);
    assert.deepEqual(norm.match(/\b(?:fretes?|mudancas?|carretos?)\b/g),[r.group]);
    assert.doesNotMatch(norm,/\b(?:caminhoes|caminhonetes|utilitarios|vans|carretinhas|furgao|regiao|garantido|profissional|seguranca|orcamento|gratis|melhor|promocao|urgente|qualidade|barato|imediato)\b/);
    if(t===t.toLowerCase()) lower++;
    else assert.ok(t.split(' ').every(w=>w===w[0].toUpperCase()+w.slice(1).toLowerCase()));
    assert.ok(r.items.length===1||r.items.length===2);
    if(r.items.length===2) {
      assert.notEqual(r.items[0],r.items[1]);
      const sig=[r.action,r.items.slice().sort().join('|'),r.ending].join(':');
      if(pairs.has(sig)) inverted++;
      pairs.add(sig);
    }
    if(r.exact) exact++;
    for(const item of r.items)terms.add(item);
    if(r.ending)terms.add(r.ending.replace(/^ (?:com|em) /,''));
    counts[r.group]++;
  }
  const n=pack.rows.length;
  assert.equal(lower*5,n);
  assert.equal(exact,24);
  assert.equal(inverted,pack.allowReverse?18562:0);
  assert.equal(n,pack.allowReverse?52400:27200);
  const mix={frete:46,mudanca:45,carreto:9};
  for(const [group,ratio] of Object.entries(mix)) assert.equal(counts[group]*100,n*ratio);
  assert.ok(Object.entries(mix).some(([group,ratio])=>pack.available[group]*100<(n+100)*ratio));
  for(const item of Object.values(additions).flat()) assert.ok(terms.has(item),item);
});
test('a versão maior inclui a menor com a grafia preservada',()=>{
  const titles=new Set(full.rows.map(r=>r.title));
  for (const r of single.rows) assert.ok(titles.has(r.title));
  for(const t of ['Frete Rápido Para Entrega De Geladeira','Mudança Residencial De Sofá E Cama Com Caminhão Pequeno','Carreto De Móveis Com Fiorino'])
    assert.ok(full.rows.some(r=>key(r.title)===key(t)),t);
});
test('o filtro rejeita pontuação, promessas, plural e termos repetidos',()=>{
  for(const t of ['Fretes de Cama','Mudanças de Cama','Carretos de Mesa','Frete de Mesa com Segurança','Frete de Mesa e Mesa',
    'Frete — Sofá','Frete de Guarda-Roupa','Frete  de Mesa','Carreto de Mesa 24 Horas','Mudança de Mesa com Qualidade'])
    assert.ok(!acceptable(t),t);
});

const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const config = require('./serverConfig');
const { OUTPUT } = require('./generateTitulosPadraoBr');
const catalog = require('./itemTitleCatalog');
const rows = JSON.parse(fs.readFileSync(OUTPUT,'utf8'));

test('o conteúdo publicado é idêntico ao lote escolhido, inclusive ordem e caixa',()=>{
  assert.deepEqual(rows,full.rows.map(r=>r.title));
  assert.equal(createHash('sha256').update(fs.readFileSync(OUTPUT)).digest('hex'),'027caf5c668b0125ecf7fc49cdb6a6f42a4ef161c4e9ac9d2dca3b12480fefff');
});

test('cada ciclo lê todos os elegíveis uma só vez e respeita o porte também em letras minúsculas', () => {
  const raw = fs.readFileSync(OUTPUT);
  assert.deepEqual(catalog.status({...config.DEFAULTS,robe:{...config.DEFAULTS.robe,itemTitlesPack:'titulospadraobr'}}), { ok:true, pack:'titulospadraobr', file:'titulospadraobr.json',
    count:rows.length, sha256:createHash('sha256').update(raw).digest('hex') });
  for(const size of ['M','p','g']){
    const expected=rows.filter(t=>size==='M'||(size==='p'?!/mudança|caminhão/i.test(t):!/frete|utilitário|caminhonete|fiorino|kombi|van|pick up|carretinha/i.test(t)));
    let last;
    for(let n=0;n<2;n++){
      const cycle=new Set();
      for(let i=0;i<expected.length;i++){
        const title=catalog.pick(OUTPUT,size);
        assert.notEqual(title,last);
        last=title;
        cycle.add(title);
      }
      assert.deepEqual(cycle,new Set(expected));
    }
  }
});

test('uma cópia incompleta ou alterada é recusada e o leitor recupera o arquivo íntegro',()=>{
  const tmp=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'titulos-test-'));
  const copy=path.join(tmp,'catalog.json');
  try{
    fs.writeFileSync(copy,'[]');
    assert.throws(()=>catalog.pick(copy,'M'),/catalog_size_invalid/);
    fs.writeFileSync(copy,fs.readFileSync(OUTPUT,'utf8').replace(/Frete/i,'Outra'));
    assert.throws(()=>catalog.pick(copy,'M'),/catalog_integrity_failed/);
    fs.copyFileSync(OUTPUT,copy);
    assert.ok(rows.includes(catalog.pick(copy,'M')));
  }finally{fs.unlinkSync(copy);fs.rmdirSync(tmp);}
});

test('seleção real do Robe e painel preservam os dois legados e o padrão dos EUA', () => {
  assert.equal(config.DEFAULTS.robe.itemTitlesPack, 'tituloscampeoes');
  assert.equal(config.pinItemTitlesPack('br', null), 'tituloscampeoes');
  assert.equal(config.pinItemTitlesPack('us', 'titulospadraobr'), 'titulosEUA');
  const specs = config.listItemTitlesPacks();
  assert.equal(specs.filter(p=>p.countries.includes('br')).length,7);
  assert.equal(specs.find(p => p.id === catalog.PACK).label, 'Padrão BR Novo (Validado)');
  const source = fs.readFileSync(path.join(__dirname, 'robe.js'), 'utf8');
  const panel = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const fn = source.slice(source.indexOf('function readJsonSafe('), source.indexOf('function writeJsonAtomic('));
  assert.match(source, /const titulo = pickRandomItemTitulo\(photoSize(?:[,)]|\s)/);
  for (const id of [catalog.PACK, 'titulos', 'titulosBR']) {
    assert.equal(config.pinItemTitlesPack('br', id), id);
    assert.ok(panel.includes('option value="' + id + '"'));
    const run = vm.runInNewContext(fn + '\npickRandomItemTitulo', {
      fs, path, itemTitleCatalog: catalog,
      serverConfig: {
        readServerConfigEffective: () => ({ robe: { itemTitlesPack: id } }),
        resolveItemTitlesPath: key => path.join(__dirname, '..', 'dados', specs.find(p => p.id === key).file)
      }
    });
    if (id === catalog.PACK) {
      assert.ok(rows.includes(run('M')));
      assert.doesNotMatch(run('G'), /Frete/i);
      assert.doesNotMatch(run('P'), /Mudança/i);
    } else {
      const originals = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'dados', id + '.json')));
      assert.ok(originals.includes(run('P')));
    }
  }
});

test('nenhum dos 45 textos com reprovação nos quatro gráficos da página 2 é admitido',()=>{
  const perReport = [
    [
      'Mudança e Frete com Caminhonete', 'Mudança de Eletrodomésticos com Furgão de Carga',
      'Fretes e Mudanças de Móveis', 'Frete com Caminhão Pequeno','Frete e Mudança com Furgão',
      'Frete de Geladeira e Fogão','Frete com Furgão Particular','Carretos e Fretes de Geladeira',
      'Frete de Sofá e Móveis com Caminhonete', 'Frete Express de Geladeira com Furgão Particular'
    ],[
      'Frete para Compras e Encomendas','Frete de Móveis e Caixas','Mudança de Móveis e Frete',
      'Frete Rápido na Cidade','Mudança com Utilitário e Frete','Frete de Caixas e Volumes',
      'Carreto e Frete com Furgão','Carreto e Frete para Compras','Mudança e Frete de Móveis',
      'Mudança e Frete com Furgão','Frete na Região Hoje','Carreto e Frete de Móveis',
      'Frete Residencial e Comercial','Carreto de Móveis e Frete','Frete Particular na Região',
      'Frete Agendado na Região'
    ],[
      'Mudança Rápida com Furgão','Carreto com Furgão Particular','Frete de Encomendas e Caixas',
      'Frete para Retirada de Móveis','Frete Rápido para Entrega'
    ],[
      'Fretes para Compras de Loja','Frete de Compras e Caixas','Coleta e Frete de Compras',
      'Fretes de Compras e Volumes','Mudanças de Móveis e Eletrodomésticos','Mudanças Residenciais com Caminhão Baú',
      'Transporte e Mudança de Móveis','Carretos com Utilitário Particular','Caminhão Baú para Mudança Residencial',
      'Utilitário Particular para Mudanças','Coleta e Carreto de Volumes','Fretes Rápidos para Compras',
      'Mudanças de Sofá e Guarda-Roupa','Frete para Entrega de Loja'
    ]
  ];
  assert.deepEqual(perReport.map(list=>list.length),[10,16,5,14]);
  const keys=new Set(rows.map(key));
  for (const ref of perReport.flat()) {
    assert.ok(!keys.has(key(ref)),ref);
  }
});
