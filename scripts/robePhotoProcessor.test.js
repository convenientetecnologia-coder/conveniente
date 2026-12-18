'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const vm = require('node:vm');
const sharp = require('sharp');
const { withPreparedPhoto } = require('./robePhotoProcessor');
const hash = buffer => crypto.createHash('sha256').update(buffer).digest('hex');
const exists = file => fs.stat(file).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error; });

async function fixture(t, extension = 'png', orientation) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'robe-photo-test-'));
  t.after(async () => { await fs.rm(directory, { recursive: true, force: true }); });
  const source = path.join(directory, 'original.' + extension);
  let image = sharp({ create: { width: 320, height: 180, channels: 3, background: '#608090' } });
  if (orientation) image = image.withMetadata({ orientation });
  await (extension === 'png' ? image.png() : image.jpeg()).toFile(source);
  return { source, before: hash(await fs.readFile(source)) };
}

for (const [extension, orientation] of [['png'], ['jfif'], ['jpg', 6]]) {
  test('real Sharp prepares a JPEG from ' + extension + (orientation ? ' with EXIF rotation' : '') + ' without editing the source', async t => {
    const { source, before } = await fixture(t, extension, orientation);
    let uploadedPath;
    const events = [];
    const result = await withPreparedPhoto(source, async prepared => {
      uploadedPath = prepared.absPath;
      assert.notEqual(uploadedPath, source);
      assert.equal(path.extname(uploadedPath), '.jpg');
      const bytes = await fs.readFile(uploadedPath), metadata = await sharp(bytes).metadata();
      assert.equal(metadata.format, 'jpeg');
      assert.equal(metadata.width, prepared.metadata.width);
      assert.equal(metadata.height, prepared.metadata.height);
      assert.equal(prepared.metadata.sourceSha256, before);
      assert.equal(prepared.metadata.outputSha256, hash(bytes));
      assert.equal(prepared.metadata.sourceWidth, orientation === 6 ? 180 : 320);
      assert.equal(prepared.metadata.sourceHeight, orientation === 6 ? 320 : 180);
      assert.ok(metadata.width < prepared.metadata.sourceWidth && metadata.width >= prepared.metadata.sourceWidth * .93);
      assert.ok(metadata.height < prepared.metadata.sourceHeight && metadata.height >= prepared.metadata.sourceHeight * .93);
      assert.ok(prepared.metadata.parameters.quality >= 89 && prepared.metadata.parameters.quality <= 96);
      return 'uploaded';
    }, { onEvent: event => events.push(event) });
    assert.equal(result, 'uploaded');
    assert.equal(await exists(uploadedPath), false);
    assert.equal(await exists(path.dirname(uploadedPath)), false);
    assert.equal(hash(await fs.readFile(source)), before);
    assert.equal(events.find(event => event.event === 'photo_sharp_cleaned').ok, true);
  });
}

test('upload failure cleans the temporary JPEG and preserves the original and the original error', async t => {
  const { source, before } = await fixture(t); let uploadPath;
  await assert.rejects(withPreparedPhoto(source, async prepared => { uploadPath = prepared.absPath; throw Error('browser_upload_failed'); }), /browser_upload_failed/);
  assert.equal(await exists(uploadPath), false);
  assert.equal(hash(await fs.readFile(source)), before);
});

test('invalid input fails explicitly without sending the raw original and the preparation queue recovers', async t => {
  const { source } = await fixture(t); const invalid = path.join(path.dirname(source), 'invalid.jpg');
  await fs.writeFile(invalid, 'not an image'); let uploads = 0;
  await assert.rejects(withPreparedPhoto(invalid, async () => uploads++), /unsupported image/i);
  assert.equal(uploads, 0);
  await withPreparedPhoto(source, async () => uploads++);
  assert.equal(uploads, 1);
  assert.equal(await fs.readFile(invalid, 'utf8'), 'not an image');
});

test('simultaneous attempts serialise native processing but allow independent upload callbacks', async t => {
  const { source, before } = await fixture(t); let active = 0, peak = 0; const paths = [];
  let releaseUploads; const uploadsReady = new Promise(resolve => { releaseUploads = resolve; });
  const events = event => {
    if (event.event === 'photo_sharp_processing') peak = Math.max(peak, ++active);
    if (event.event === 'photo_sharp_prepared') active--;
  };
  await Promise.all(Array.from({ length: 4 }, () => withPreparedPhoto(source, async prepared => {
    paths.push(prepared.absPath); if (paths.length === 4) releaseUploads(); await uploadsReady;
  }, { onEvent: events })));
  assert.equal(peak, 1); assert.equal(active, 0); assert.equal(new Set(paths).size, 4);
  for (const file of paths) assert.equal(await exists(file), false);
  assert.equal(hash(await fs.readFile(source)), before);
});

test('actual Robe upload block sends the processed path and releases its watcher on success or upload failure', async t => {
  const { source, before } = await fixture(t);
  const code = await fs.readFile(path.join(__dirname, 'robe.js'), 'utf8');
  const start = code.indexOf("        await waitBeforeComposeAction(composePlan, 'before_upload'");
  const end = code.indexOf("        completedFields.add('photos');", start);
  assert.ok(start > 0 && end > start);
  for (const fail of [false, true]) {
    const rows = []; let cancelled = 0, uploaded;
    const context = { nome: 'fixture', attId: 'fixture', fotoNome: 'p/original.png', fotoPath: source,
      fotoUploaded: false, composePlan: {}, page: {}, completedFields: new Set(),
      waitBeforeComposeAction: async () => {}, sleep: async () => {}, jitter: () => 0,
      inputFoto: { evaluate: async () => ({}), uploadFile: async file => {
        uploaded = file; assert.notEqual(file, source); assert.equal(await exists(file), true);
        if (fail) throw Error('fixture_upload_error');
      } }, stepLog: { appendJSONL: (_name, _kind, row) => rows.push(row) }, require: name => {
        if (name === './robePhotoProcessor') return { withPreparedPhoto };
        if (name === './photoUpload') return { watchPhotoUpload: () => ({ wait: async () => ({ ok: true }), cancel: () => cancelled++ }) };
        throw Error(name);
      } };
    const run = vm.runInNewContext('(async()=>{' + code.slice(start, end) + '})()', context);
    if (fail) await assert.rejects(run, /fixture_upload_error/); else await run;
    assert.equal(context.fotoUploaded, !fail); assert.equal(cancelled, 1);
    assert.equal(await exists(uploaded), false);
    assert.equal(rows.find(row => row.step === 'photo_sharp_cleaned').ok, true);
    assert.ok(rows.filter(row => row.step.startsWith('photo_sharp_') || row.step === 'upload_start').every(row => row.file === 'p/original.png'));
    assert.equal(hash(await fs.readFile(source)), before);
  }
});

test('orphan sweep removes only expired owned jobs and leaves unrelated temporary files alone', async t => {
  const { source } = await fixture(t);
  const root = path.join(os.tmpdir(), 'conveniente-robe-sharp-v1'); await fs.mkdir(root, { recursive: true });
  const oldJob = path.join(root, process.pid + '-' + crypto.randomUUID());
  const unrelated = path.join(root, 'keep-' + crypto.randomUUID() + '.txt');
  await fs.mkdir(oldJob); await fs.writeFile(path.join(oldJob, 'image.jpg'), 'expired'); await fs.writeFile(unrelated, 'keep');
  t.after(async () => fs.rm(unrelated, { force: true }));
  const old = new Date(Date.now() - 25 * 3600000); await fs.utimes(oldJob, old, old);
  await withPreparedPhoto(source, async () => {});
  assert.equal(await exists(oldJob), false); assert.equal(await fs.readFile(unrelated, 'utf8'), 'keep');
});

test('the photo reservation and confirmed-publication bookkeeping still use the original photo identity', async () => {
  const code = await fs.readFile(path.join(__dirname, 'robe.js'), 'utf8');
  assert.ok(code.includes('fotos.pickPhotoForAccount(nome, workingNames, postingSize ? { size: postingSize } : undefined)'), 'source selection still comes from fotos.js');
  assert.ok(/markPostedAndMaybeDelete\(nome, fotoNome,/.test(code), 'confirmed publication commits original photo identity');
  assert.ok(/releaseReservation\(nome, fotoNome\)/.test(code), 'failure releases original reservation');
  assert.ok(!/uploadFile\(fotoPath\)/.test(code), 'no unprocessed original is uploaded');
});
