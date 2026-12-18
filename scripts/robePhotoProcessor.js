'use strict';

// Transform only the upload copy. fotos.js remains the owner of source selection,
// reservations, postedBy history and deletion of the original P/M/G photograph.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const sharp = require('sharp');

sharp.concurrency(1);
sharp.cache({ memory: 20, files: 0, items: 16 });

const TEMP_ROOT = path.join(os.tmpdir(), 'conveniente-robe-sharp-v1');
const JOB_NAME = /^\d+-[0-9a-f-]{36}$/;
const MAX_INPUT_PIXELS = 40000000;
const MAX_SOURCE_BYTES = 64 * 1024 * 1024;
const STAGE_TIMEOUT_SECONDS = 20;
const ORPHAN_AGE_MS = 24 * 60 * 60 * 1000;
let preparationTail = Promise.resolve();

const sha256 = buffer => crypto.createHash('sha256').update(buffer).digest('hex');
const decimal = (min, max, digits) => Number((min + crypto.randomInt(0, 1000000) / 1000000 * (max - min)).toFixed(digits));
const integer = (min, max) => crypto.randomInt(min, max + 1);
const openImage = input => sharp(input, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'warning' }).timeout({ seconds: STAGE_TIMEOUT_SECONDS });

function emit(options, event, data = {}) {
  try { if (typeof options.onEvent === 'function') options.onEvent({ event, ...data }); } catch {}
}

async function safeRemoveJob(directory) {
  const resolved = path.resolve(directory);
  if (path.dirname(resolved) !== path.resolve(TEMP_ROOT) || !JOB_NAME.test(path.basename(resolved))) {
    throw new Error('photo_sharp_unsafe_cleanup_path');
  }
  const stat = await fs.lstat(resolved).catch(error => { if (error.code !== 'ENOENT') throw error; });
  if (!stat) return;
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('photo_sharp_unsafe_cleanup_type');
  await fs.rm(resolved, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
}

async function pruneOrphans() {
  await fs.mkdir(TEMP_ROOT, { recursive: true });
  const rootStat = await fs.lstat(TEMP_ROOT);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Error('photo_sharp_unsafe_temp_root');
  // Only this module's UUID jobs, never files in the original photo folders.
  for (const entry of (await fs.readdir(TEMP_ROOT, { withFileTypes: true })).slice(0, 1000)) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || !JOB_NAME.test(entry.name)) continue;
    const directory = path.join(TEMP_ROOT, entry.name);
    const stat = await fs.lstat(directory);
    if (Date.now() - stat.mtimeMs > ORPHAN_AGE_MS) await safeRemoveJob(directory);
  }
}

async function preparePhoto(sourcePath, options = {}) {
  const startedAt = Date.now();
  emit(options, 'photo_sharp_processing');
  await pruneOrphans();
  const source = path.resolve(sourcePath);
  const stat = await fs.stat(source);
  if (!stat.isFile() || stat.size > MAX_SOURCE_BYTES) throw new Error('photo_sharp_source_size_invalid');
  const original = await fs.readFile(source);
  if (original.length > MAX_SOURCE_BYTES) throw new Error('photo_sharp_source_size_invalid');
  const { data: base, info } = await openImage(original).autoOrient()
    .flatten({ background: '#ffffff' }).toColourspace('srgb')
    .png({ compressionLevel: 1 }).toBuffer({ resolveWithObject: true });
  const width = info.width, height = info.height;
  if (width < 64 || height < 64) throw new Error('photo_sharp_source_too_small');
  const cut = dimension => integer(Math.max(1, Math.floor(dimension * 0.010)), Math.max(2, Math.floor(dimension * 0.025)));
  const parameters = {
    flip: integer(0, 1) === 1, angle: decimal(-0.65, 0.65, 2),
    left: cut(width), right: cut(width), top: cut(height), bottom: cut(height),
    contrast: decimal(0.985, 1.015, 3), brightnessOffset: decimal(-1.5, 1.5, 2),
    saturation: decimal(0.985, 1.015, 3), brightness: decimal(0.99, 1.01, 3),
    sigma: decimal(0.55, 0.80, 2), quality: integer(89, 96),
    chromaSubsampling: integer(0, 1) ? '4:4:4' : '4:2:0'
  };
  const radians = Math.abs(parameters.angle) * Math.PI / 180;
  const zoom = Math.max((width * Math.cos(radians) + height * Math.sin(radians)) / width,
    (height * Math.cos(radians) + width * Math.sin(radians)) / height) + 0.012;
  let rotation = openImage(base);
  if (parameters.flip) rotation = rotation.flop();
  const rotated = await rotation.resize(Math.ceil(width * zoom), Math.ceil(height * zoom), { fit: 'fill' })
    .rotate(parameters.angle, { background: '#ffffff' }).png({ compressionLevel: 1 })
    .toBuffer({ resolveWithObject: true });
  const left = Math.max(0, Math.floor((rotated.info.width - width) / 2) + parameters.left);
  const top = Math.max(0, Math.floor((rotated.info.height - height) / 2) + parameters.top);
  const cropWidth = Math.min(width - parameters.left - parameters.right, rotated.info.width - left);
  const cropHeight = Math.min(height - parameters.top - parameters.bottom, rotated.info.height - top);
  const outputWidth = Math.max(50, cropWidth - integer(0, 2));
  const outputHeight = Math.max(50, cropHeight - integer(0, 2));
  const output = await openImage(rotated.data).extract({ left, top, width: cropWidth, height: cropHeight })
    .resize(outputWidth, outputHeight, { fit: 'fill' })
    .linear(parameters.contrast, parameters.brightnessOffset)
    .modulate({ brightness: parameters.brightness, saturation: parameters.saturation, hue: 0 })
    .sharpen({ sigma: parameters.sigma, m1: 0.15, m2: 0.7 })
    .jpeg({ quality: parameters.quality, chromaSubsampling: parameters.chromaSubsampling, mozjpeg: true }).toBuffer();
  const directory = path.join(TEMP_ROOT, process.pid + '-' + crypto.randomUUID());
  await fs.mkdir(directory);
  const absPath = path.join(directory, 'image.jpg');
  try { await fs.writeFile(absPath, output, { flag: 'wx' }); }
  catch (error) { await safeRemoveJob(directory); throw error; }
  const metadata = {
    sourceSha256: sha256(original), outputSha256: sha256(output), sourceBytes: original.length, outputBytes: output.length,
    sourceWidth: width, sourceHeight: height, width: outputWidth, height: outputHeight,
    elapsedMs: Date.now() - startedAt, sharpVersion: sharp.versions.sharp, parameters
  };
  emit(options, 'photo_sharp_prepared', metadata);
  return { absPath, metadata, cleanup: () => safeRemoveJob(directory) };
}

async function withPreparedPhoto(sourcePath, usePhoto, options = {}) {
  // Serialise native processing only; do not hold this queue while the browser uploads.
  const preparation = preparationTail.then(() => preparePhoto(sourcePath, options));
  preparationTail = preparation.catch(() => {});
  let prepared;
  try {
    prepared = await preparation;
    return await usePhoto(prepared);
  } catch (error) {
    emit(options, 'photo_sharp_failed', { phase: prepared ? 'upload' : 'processing', error: String(error.message || error).slice(0, 180) });
    throw error;
  } finally {
    if (prepared) {
      try { await prepared.cleanup(); emit(options, 'photo_sharp_cleaned', { ok: true }); }
      catch (error) { emit(options, 'photo_sharp_cleaned', { ok: false, error: String(error.message || error).slice(0, 180) }); }
    }
  }
}

module.exports = { withPreparedPhoto };
