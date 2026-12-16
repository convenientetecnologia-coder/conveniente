'use strict';

// Executar com node scripts/generateTitulosPadraoBr.js. A mesma semente reproduz o lote.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const OUTPUT = path.join(__dirname, '..', 'dados', 'titulospadraobr.json');
const QUOTAS = Object.freeze({ frete: 92000, mudanca: 90000, carreto: 18000 });
const PLURALS = new Set(['Mudanças com Utilitário Particular', 'Carretos de Sofá e Cama']);
const BLOCKED = /,|\b(?:furgao|regiao|geladeira|entrega de loja|preco justo|valor acessivel|promocao|barato|24h|imbativel|garantido)\b/;
const normalize = s => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();

function classify(title) {
  if (typeof title !== 'string' || !title || title.length > 80 ||
      title !== title.trim() || /\s{2}|[\u0000-\u001f]/.test(title)) return null;
  const key = normalize(title);
  if (BLOCKED.test(key)) return null;
  const hits = key.match(/\b(?:fretes?|mudancas?|carretos?)\b/g);
  if (!hits || hits.length !== 1 || (hits[0].endsWith('s') && !PLURALS.has(title))) return null;
  const family = hits[0].replace(/s$/, '');
  if (family === 'frete' && !/\b(?:compras|loja|marketplace)\b/.test(key)) return null;
  return family;
}

function randomSource(seed) {
  let x = seed >>> 0;
  return () => {
    x = (x + 0x6D2B79F5) >>> 0;
    let y = Math.imul(x ^ (x >>> 15), 1 | x);
    y ^= y + Math.imul(y ^ (y >>> 7), 61 | y);
    return ((y ^ (y >>> 14)) >>> 0) / 4294967296;
  };
}

const vehicles = [
  'Utilitário Particular', 'Caminhonete Particular', 'Caminhonete Aberta',
  'Caminhão Baú Pequeno', 'Caminhão Pequeno', 'Utilitário Espaçoso', 'Caminhão Baú'
];
const loads = [
  'Casa e Apartamento', 'Apartamento e Móveis', 'Residencial Completa', 'Cômodos e Móveis',
  'Casa Completa', 'Apartamento Completo', 'Guarda-Roupa e Sofá', 'Cama e Armário',
  'Sofá e Móveis', 'Móveis e Eletrodomésticos', 'Móveis Residenciais', 'Cama e Colchão'
];
const smallLoads = [
  'Móveis e Eletrodomésticos', 'Guarda-Roupa e Armário', 'Sofá e Poltrona',
  'Guarda-Roupa e Cama', 'Cama e Colchão', 'Móveis e Caixas', 'Móveis', 'Sofá e Cama'
];
const examples = {
  frete: [
    'Frete Rápido para Compras', 'Frete de Compras de Loja', 'Frete para Retirada de Compras',
    'Frete de Compras de Móveis', 'Frete para Retirada em Loja', 'Frete e Entrega de Compras',
    'Frete de Compras e Volumes', 'Frete de Compras do Dia', 'Frete Rápido de Loja e Compras',
    'Retirada e Frete de Compras', 'Entrega e Frete de Loja', 'Compras de Loja com Frete',
    'Compras do Marketplace com Frete', 'Retirada de Compras com Frete'
  ],
  mudanca: ['Mudanças com Utilitário Particular'],
  carreto: [
    'Carretos de Sofá e Cama', 'Carreto de Móveis e Eletrodomésticos',
    'Carreto de Guarda-Roupa e Armário', 'Carreto de Sofá e Poltrona', 'Carreto de Guarda-Roupa e Cama',
    'Carreto de Cama e Colchão com Utilitário', 'Carreto de Móveis e Caixas',
    'Carreto com Caminhão Pequeno', 'Carreto com Caminhonete Aberta', 'Carreto com Utilitário Espaçoso',
    'Carreto Rápido com Utilitário', 'Carreto Residencial com Caminhonete',
    'Transporte e Carreto de Móveis', 'Utilitário Espaçoso para Carreto'
  ]
};

// Grupos por ambiente. Cada par é de itens complementares, sem inverter o mesmo par
// para fabricar uma segunda opção. Não usar números de série, cidades ou preços.
const furniture = [
  'Móveis de Sala', 'Móveis de Quarto', 'Móveis de Cozinha', 'Móveis de Escritório',
  'Móveis de Madeira', 'Móveis de Varanda', 'Móveis de Jardim', 'Móveis Infantis',
  'Móveis de Sala de Jantar', 'Móveis de Home Office', 'Móveis de Área Externa'
];
function addPairs(first, second) {
  for (const a of first.split('|')) {
    furniture.push(a);
    for (const b of second.split('|')) furniture.push(a + ' e ' + b);
  }
}
addPairs('Sofá|Sofá de Canto|Sofá Retrátil|Sofá de Dois Lugares|Sofá de Três Lugares|Sofá-Cama|Poltrona',
  'Mesa de Centro|Rack|Estante|Aparador|Pufe|Painel de TV|Mesa Lateral|Banco');
addPairs('Mesa|Mesa de Jantar|Mesa Redonda|Mesa de Madeira|Mesa Retangular|Mesa de Vidro|Mesa Dobrável',
  'Cadeiras|Bancos|Cristaleira|Aparador|Buffet|Banquetas');
addPairs('Cama|Cama de Casal|Cama de Solteiro|Cama Infantil|Cama Box|Beliche|Bicama',
  'Colchão|Armário|Guarda-Roupa|Cômoda|Mesa de Cabeceira|Sapateira|Estante');
addPairs('Guarda-Roupa|Armário de Quarto|Cômoda|Penteadeira|Berço',
  'Mesa de Cabeceira|Gaveteiro|Prateleiras|Poltrona|Espelho');
addPairs('Escrivaninha|Mesa de Trabalho|Mesa de Escritório|Bancada|Mesa de Estudo',
  'Cadeira|Cadeira de Escritório|Gaveteiro|Armário|Estante|Nicho|Prateleiras');
addPairs('Armário de Cozinha|Balcão|Paneleiro|Fruteira', 'Mesa|Banquetas|Cadeiras|Prateleiras|Bancada');
addPairs('Mesa de Jardim|Mesa de Varanda|Banco de Jardim|Banco de Madeira',
  'Poltronas|Cadeiras|Espreguiçadeiras|Bancos Dobráveis');
const items = [...new Set([...furniture, 'Sofá e Poltrona', 'Sofá e Cama', 'Cama e Colchão',
  'Guarda-Roupa e Sofá', 'Guarda-Roupa e Cama', 'Guarda-Roupa e Armário', 'Mesa e Quatro Cadeiras',
  'Colchão de Casal', 'Colchão de Solteiro', 'Estante e Rack', 'Cômoda e Sapateira', 'Rack e Painel de TV'])];

const destinations = [
  'Casa', 'Apartamento', 'Sobrado', 'Casa Nova', 'Apartamento Novo', 'Residência',
  'Casa de Campo', 'Casa de Praia', 'Chácara', 'Condomínio', 'Kitnet', 'Estúdio', 'Casa Térrea',
  'Loft', 'Casa de Vila', 'Apartamento Mobiliado', 'Flat', 'Sítio'
];
// Artigos explícitos evitam erros de concordância em "da/do" e "para a/o".
const homes = [
  'a Casa', 'o Apartamento', 'o Sobrado', 'a Casa Térrea', 'a Casa de Vila', 'a Chácara',
  'a Casa de Praia', 'a Casa de Campo', 'o Condomínio', 'a Kitnet', 'o Loft', 'o Estúdio',
  'o Flat', 'o Depósito', 'o Guarda-Móveis', 'o Sítio'
];
const stops = homes.map(home => home.slice(2));
const routes = homes.flatMap(from => homes.filter(to => to !== from &&
  !(from.includes('Casa') && to.includes('Casa'))).map(to => 'D' + from + ' para ' + to));
const handlings = ['Retirada em ', 'Coleta em ', 'Entrega em '].flatMap(prefix => stops.map(place => prefix + place));
const shipping = [...examples.frete,
  'Frete de Compras', 'Frete para Compras de Loja', 'Frete de Compras do Marketplace',
  'Frete de Itens de Loja', 'Frete para Compras Residenciais', 'Frete para Compras no Comércio',
  'Frete para Compras no Marketplace', 'Frete para Encomendas de Loja', 'Frete de Loja para Casa',
  'Frete de Compras e Encomendas', 'Frete para Coleta de Compras', 'Frete para Compras de Móveis',
  'Frete e Retirada de Compras', 'Frete de Loja', 'Frete para Compras em Loja',
  'Coleta e Frete de Compras', 'Retirada e Frete de Itens de Loja', 'Entrega e Frete de Compras',
  'Coleta e Frete de Compras do Marketplace', 'Retirada e Frete de Compras em Loja',
  'Retirada e Frete de Encomendas de Loja', 'Coleta e Frete de Itens de Loja',
  'Itens de Loja com Frete', 'Encomendas de Loja com Frete', 'Compras Residenciais com Frete',
  'Compras no Comércio com Frete', 'Compras e Volumes com Frete', 'Compras de Móveis com Frete',
  'Compras em Loja com Frete', 'Compras e Encomendas com Frete', 'Coleta de Compras com Frete'
];

const moving = [];
for (const v of ['', ...vehicles]) {
  const suffix = v ? ' com ' + v : '';
  for (const load of loads) {
    const complete = /Complet/.test(load);
    if (v && complete && !v.startsWith('Caminhão')) continue;
    const phrase = (load === 'Residencial Completa' ? ' ' : ' de ') + load;
    for (const prefix of ['Mudança', 'Transporte e Mudança', 'Coleta e Mudança']) {
      moving.push({ text: prefix + phrase + suffix, load });
    }
    if (!complete && !load.includes('Residenciais')) {
      moving.push({ text: 'Mudança Residencial' + phrase + suffix, load });
    }
    if (v) moving.push({ text: v + ' para Mudança' + phrase, load });
  }
}
const cartage = [];
for (const load of smallLoads) {
  for (const v of ['', ...vehicles]) {
    const suffix = v ? ' com ' + v : '';
    cartage.push('Carreto de ' + load + suffix, 'Transporte e Carreto de ' + load + suffix);
  }
}
for (const v of vehicles) cartage.push('Carreto com ' + v, 'Carreto Residencial com ' + v);

function build(seed = 20261215) {
  const random = randomSource(seed);
  const pick = list => list[Math.floor(random() * list.length)];
  const result = [];
  const seen = new Set();
  function add(title, family) {
    if (title.length > 80 || /\b(Coleta|Retirada|Entrega|Móveis|Casa|Apartamento|Mesa|Banco)\b.*\b\1\b/i.test(title)) return;
    if (classify(title) !== family) throw Error('Título fora da regra: ' + title);
    const key = normalize(title);
    if (!seen.has(key)) {
      seen.add(key);
      result.push(title);
    }
  }
  function fill(family, count, candidate) {
    const target = result.length + count;
    for (let n = 0; result.length < target; n++) {
      if (n >= count * 50) throw Error('Combinações insuficientes: ' + family);
      add(candidate(), family);
    }
  }
  function block(family, bases, quotaEnd, makeEnd, makeOther) {
    const target = result.length + QUOTAS[family];
    for (const text of [...examples[family], ...bases]) add(text, family);
    fill(family, quotaEnd, makeEnd);
    fill(family, target - result.length, makeOther);
    if (result.length !== target) throw Error('Cota incorreta: ' + family);
  }
  const ending = shipping.filter(s => s.endsWith('com Frete'));
  const opening = shipping.filter(s => !s.endsWith('com Frete'));
  function purchase() {
    const item = pick(items);
    return random() < 0.12 ? item : item + ' para ' + pick(destinations);
  }
  block('frete', shipping, 21800,
    () => purchase() + ' – ' + pick(ending),
    () => {
      const base = pick(opening);
      return base + ' – ' + (base.endsWith('para Casa') ? pick(items) : purchase());
    });
  function moveDetail(item) {
    const kind = random();
    if (kind < 0.2) return item;
    if (kind < 0.5) return item + ' para ' + pick(destinations);
    if (kind < 0.75) return item + ' com ' + pick(['Retirada', 'Entrega']) + ' em ' + pick(stops);
    return item + ' ' + pick(routes).replace(/^D/, 'd');
  }
  function byVehicle(family) {
    const item = pick(items);
    return moveDetail(item) +
      ' – ' + pick(vehicles) + ' para ' + family;
  }
  block('mudanca', [...moving.map(m => m.text), ...vehicles.flatMap(v =>
    ['Mudança com ' + v, v + ' para Mudança', v + ' para Mudança Residencial'])], 15200,
    () => byVehicle('Mudança'),
    () => {
      if (random() < 0.24) {
        const v = pick(vehicles);
        const service = random() < 0.6 ? 'Mudança com ' + v : v + ' para Mudança Residencial';
        return service + ' – ' + moveDetail(pick(items));
      }
      const { text, load } = pick(moving);
      const broad = /Casa|Apartamento|Residencial|Cômodos/.test(load);
      if (broad) return text + ' – ' + pick(items);
      return text + ' – ' + pick(random() < 0.55 ? handlings : routes);
    });
  block('carreto', [...cartage, ...vehicles.map(v => v + ' para Carreto')], 3100,
    () => byVehicle('Carreto'), () => pick(cartage) + ' – ' + pick(random() < 0.5 ? handlings : routes));
  // Fisher-Yates sobre o lote selecionado, nunca sobre o produto cartesiano.
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

function writeCatalog() {
  const titles = build();
  const tmp = OUTPUT + '.' + process.pid + '.tmp';
  const hash = createHash('sha256');
  const fd = fs.openSync(tmp, 'wx');
  try {
    try {
      let buffer = '[\n';
      for (let i = 0; i < titles.length; i++) {
        buffer += JSON.stringify(titles[i]) + (i === titles.length - 1 ? '\n]\n' : ',\n');
        if (buffer.length >= 65536 || i === titles.length - 1) {
          fs.writeFileSync(fd, buffer, 'utf8');
          hash.update(buffer);
          buffer = '';
        }
      }
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, OUTPUT);
  } finally { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); }
  return { file: OUTPUT, count: titles.length, mix: QUOTAS, sha256: hash.digest('hex') };
}
module.exports = { build, classify, writeCatalog, QUOTAS, OUTPUT };
if (require.main === module) console.log(writeCatalog());
