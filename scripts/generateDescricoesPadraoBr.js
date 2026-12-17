'use strict';

// Descriptions are composed on demand. This command only copies/cleans titles
// and validates the compact matrices; it never materializes a description pool.
const fs = require('node:fs');
const path = require('node:path');
function generateChampionTitles({ input = path.join(__dirname, '..', 'dados', 'titulos.json'),
  output = path.join(__dirname, '..', 'dados', 'tituloscampeoes.json') } = {}) {
  if (path.resolve(input).toLowerCase() === path.resolve(output).toLowerCase()) throw Error('titles_source_must_be_preserved');
  const original = JSON.parse(fs.readFileSync(input, 'utf8'));
  if (!Array.isArray(original) || !original.length || original.some(t => typeof t !== 'string' || !t.trim())) throw Error('invalid_original_titles');
  const titles = original.map(title => title.replace(/,/g, ' ').replace(/\s+/gu, ' ').trim());
  const temporary = output + '.' + process.pid + '.tmp';
  fs.writeFileSync(temporary, '[\n' + titles.map(title => JSON.stringify(title)).join(',\n') + '\n]\n', 'utf8');
  fs.renameSync(temporary, output);
  return { file: output, count: titles.length };
}
if (require.main === module) {
  const composer = require('./descricaoComposer');
  console.log(JSON.stringify({ titles: generateChampionTitles(), matrices: composer.catalogInfo() }, null, 2));
}
module.exports = { generateChampionTitles };
