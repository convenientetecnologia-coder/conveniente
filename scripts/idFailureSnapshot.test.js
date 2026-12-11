'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {write} = require('./idFailureSnapshot');

test('failure snapshots retain five JSON files and preserve documents and other profiles', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'id-snapshot-'));
  try {
    const dir = path.join(root, 'city-123');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, '1796949000000_failure.png'), 'image');
    fs.writeFileSync(path.join(dir, 'manifest.json'), '{}');
    const other = write(root, 'other-456', {error: 'old'}, 1796949000000);
    for (let i = 0; i < 7; i++) write(root, 'city-123', {error: 'error-' + i}, 1796949000000 + i);
    const files = fs.readdirSync(dir).filter(n => n.endsWith('_failure.json')).sort();
    assert.equal(files.length, 5);
    assert.equal(files[0], '1796949000002_failure.json');
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, files[4]))).error, 'error-6');
    assert.equal(fs.existsSync(other), true);
    assert.equal(fs.existsSync(path.join(dir, '1796949000000_failure.png')), true);
    assert.equal(fs.existsSync(path.join(dir, 'manifest.json')), true);
  } finally { fs.rmSync(root, {recursive: true, force: true}); }
});

test('failure snapshots reject path escapes and do not overwrite an existing file', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'id-snapshot-'));
  try {
    for (const nome of ['..', '../escape', 'C:/escape', 'a/b']) assert.throws(() => write(root, nome, {}), /invalid_id_snapshot_profile/);
    const file = write(root, 'city-123', {error: 'first'}, 1796949000000);
    assert.throws(() => write(root, 'city-123', {error: 'overwrite'}, 1796949000000), /EEXIST/);
    assert.equal(JSON.parse(fs.readFileSync(file)).error, 'first');
  } finally { fs.rmSync(root, {recursive: true, force: true}); }
});
