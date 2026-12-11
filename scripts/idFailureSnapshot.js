'use strict';
const fs = require('node:fs');
const path = require('node:path');

// Keep only the five most recent JSON failures per known profile. Documents,
// screenshots and unrelated files are outside this retention rule.
function write(root, nome, value, now = Date.now()) {
  if (!/^[\w.-]{1,180}$/.test(String(nome)) || nome === '.' || nome === '..') throw Error('invalid_id_snapshot_profile');
  if (!/^\d{13}$/.test(String(now))) throw Error('invalid_id_snapshot_time');
  fs.mkdirSync(root, {recursive: true});
  const realRoot = fs.realpathSync(root);
  const dir = path.join(realRoot, nome);
  fs.mkdirSync(dir, {recursive: true});
  const realDir = fs.realpathSync(dir);
  if (!realDir.startsWith(realRoot + path.sep)) throw Error('invalid_id_snapshot_path');
  const file = path.join(realDir, `${now}_failure.json`);
  fs.writeFileSync(file, JSON.stringify(value, null, 2), {flag: 'wx'});
  const failures = fs.readdirSync(realDir, {withFileTypes: true})
    .filter(e => e.isFile() && !e.isSymbolicLink() && /^\d{13}_failure\.json$/.test(e.name))
    .sort((a, b) => b.name.localeCompare(a.name));
  for (const entry of failures.slice(5)) fs.unlinkSync(path.join(realDir, entry.name));
  return file;
}

module.exports = {write};
