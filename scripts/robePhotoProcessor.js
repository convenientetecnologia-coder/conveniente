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
const pick = list => list[crypto.randomInt(0, list.length)];
const pad2 = n => String(n).padStart(2, '0');
const pad3 = n => String(n).padStart(3, '0');
const openImage = input => sharp(input, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'warning' }).timeout({ seconds: STAGE_TIMEOUT_SECONDS });

function emit(options, event, data = {}) {
  try {
    if (typeof options.onEvent === 'function') options.onEvent({ event, ...data });
  } catch {}
}

function buildRealisticCaptureDate() {
  const now = new Date();
  const minAgoMs = 15 * 60 * 1000;
  const maxAgoMs = 72 * 60 * 60 * 1000;

  const randomOffsetMs = crypto.randomInt(minAgoMs, maxAgoMs + 1);
  const capture = new Date(now.getTime() - randomOffsetMs);

  const hour = capture.getHours();
  if (hour < 7 || hour > 20) {
    capture.setHours(integer(7, 20), integer(0, 59), integer(0, 59), integer(100, 999));
  }

  if (capture.getTime() > now.getTime() - minAgoMs) {
    capture.setDate(capture.getDate() - 1);
  }

  return capture;
}

function buildDeviceProfile() {
  const dt = buildRealisticCaptureDate();
  const yyyy = dt.getFullYear();
  const mm = pad2(dt.getMonth() + 1);
  const dd = pad2(dt.getDate());
  const hh = pad2(dt.getHours());
  const min = pad2(dt.getMinutes());
  const ss = pad2(dt.getSeconds());
  const ms = pad3(dt.getMilliseconds());

  const exifDate = `${yyyy}:${mm}:${dd} ${hh}:${min}:${ss}`;
  const osType = pick(['ios', 'samsung', 'motorola']);

  if (osType === 'ios') {
    const iphone = pick([
      { model: 'iPhone 14', sw: '17.6.1', fNumber: '1.5', focal: '5.7' },
      { model: 'iPhone 14 Pro', sw: '18.1.1', fNumber: '1.78', focal: '6.86' },
      { model: 'iPhone 15', sw: '18.2', fNumber: '1.6', focal: '5.96' },
      { model: 'iPhone 15 Pro', sw: '18.3.1', fNumber: '1.78', focal: '6.765' },
      { model: 'iPhone 16', sw: '18.4', fNumber: '1.6', focal: '5.96' },
      { model: 'iPhone 16 Pro', sw: '18.5', fNumber: '1.78', focal: '6.765' },
      { model: 'iPhone 17', sw: '19.1', fNumber: '1.6', focal: '5.96' }
    ]);
    const seq = String(integer(1024, 9899)).padStart(4, '0');
    return {
      os: 'ios',
      fileName: `IMG_${seq}.JPG`,
      exif: {
        IFD0: {
          Make: 'Apple',
          Model: iphone.model,
          Software: iphone.sw,
          DateTime: exifDate,
          Orientation: '1'
        },
        IFD2: {
          DateTimeOriginal: exifDate,
          DateTimeDigitized: exifDate,
          FNumber: iphone.fNumber,
          FocalLength: iphone.focal,
          ColorSpace: '1'
        }
      }
    };
  }

  if (osType === 'samsung') {
    const galaxy = pick([
      { model: 'SM-A346M', sw: 'A346MUBS7CXH1', fNumber: '1.8', focal: '5.54' },
      { model: 'SM-A546E', sw: 'A546EXXS9CXH3', fNumber: '1.8', focal: '5.54' },
      { model: 'SM-A556E', sw: 'A556EXXS5AXH2', fNumber: '1.8', focal: '5.54' },
      { model: 'SM-S911B', sw: 'S911BXXS6CXH7', fNumber: '1.8', focal: '5.4' },
      { model: 'SM-S921B', sw: 'S921BXXS3AXH5', fNumber: '1.8', focal: '5.4' }
    ]);
    return {
      os: 'samsung',
      fileName: `${yyyy}${mm}${dd}_${hh}${min}${ss}.jpg`,
      exif: {
        IFD0: {
          Make: 'samsung',
          Model: galaxy.model,
          Software: galaxy.sw,
          DateTime: exifDate,
          Orientation: '1'
        },
        IFD2: {
          DateTimeOriginal: exifDate,
          DateTimeDigitized: exifDate,
          FNumber: galaxy.fNumber,
          FocalLength: galaxy.focal,
          ColorSpace: '1'
        }
      }
    };
  }

  const moto = pick([
    { model: 'moto g54 5G', sw: 'T3TDS33.16-78-2', fNumber: '1.8', focal: '4.71' },
    { model: 'moto g84 5G', sw: 'T2TCS33.18-115-1', fNumber: '1.88', focal: '4.82' },
    { model: 'moto g34 5G', sw: 'U1UGS34.23-82-2', fNumber: '1.8', focal: '4.71' },
    { model: 'motorola edge 40', sw: 'T2TLS33.3-62-3', fNumber: '1.4', focal: '5.18' },
    { model: 'motorola edge 50 fusion', sw: 'U1UUS34.33-48-1', fNumber: '1.88', focal: '4.82' }
  ]);
  return {
    os: 'motorola',
    fileName: `IMG_${yyyy}${mm}${dd}_${hh}${min}${ss}${ms}.jpg`,
    exif: {
      IFD0: {
        Make: 'motorola',
        Model: moto.model,
        Software: moto.sw,
        DateTime: exifDate,
        Orientation: '1'
      },
      IFD2: {
        DateTimeOriginal: exifDate,
        DateTimeDigitized: exifDate,
        FNumber: moto.fNumber,
        FocalLength: moto.focal,
        ColorSpace: '1'
      }
    }
  };
}

function buildSensorNoiseBuffer(width, height, intensity) {
  const size = width * height * 3;
  const raw = crypto.randomBytes(size);
  for (let i = 0; i < size; i++) {
    const centered = ((raw[i] / 255) - 0.5) * 2 * intensity;
    raw[i] = Math.max(0, Math.min(255, Math.round(128 + centered)));
  }
  return sharp(raw, { raw: { width, height, channels: 3 } }).png().toBuffer();
}

async function safeRemoveJob(directory) {
  const resolved = path.resolve(directory);
  if (path.dirname(resolved) !== path.resolve(TEMP_ROOT) || !JOB_NAME.test(path.basename(resolved))) {
    throw new Error('photo_sharp_unsafe_cleanup_path');
  }
  const stat = await fs.lstat(resolved).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!stat) return;
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('photo_sharp_unsafe_cleanup_type');
  await fs.rm(resolved, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
}

async function pruneOrphans() {
  await fs.mkdir(TEMP_ROOT, { recursive: true });
  const rootStat = await fs.lstat(TEMP_ROOT);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Error('photo_sharp_unsafe_temp_root');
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

  const { data: base, info } = await openImage(original)
    .autoOrient()
    .flatten({ background: '#ffffff' })
    .toColourspace('srgb')
    .png({ compressionLevel: 1 })
    .toBuffer({ resolveWithObject: true });

  const width = info.width;
  const height = info.height;
  if (width < 64 || height < 64) throw new Error('photo_sharp_source_too_small');

  // Corte assimétrico inteligente: desloca o veículo no quadro sem cortar o objeto
  const heavySideH = integer(0, 1) === 1;
  const heavySideV = integer(0, 1) === 1;
  const cutSmall = dim => integer(Math.max(2, Math.floor(dim * 0.005)), Math.max(4, Math.floor(dim * 0.02)));
  const cutLarge = dim => integer(Math.max(8, Math.floor(dim * 0.055)), Math.max(12, Math.floor(dim * 0.095)));

  const leftCut = heavySideH ? cutLarge(width) : cutSmall(width);
  const rightCut = heavySideH ? cutSmall(width) : cutLarge(width);
  const topCut = heavySideV ? cutLarge(height) : cutSmall(height);
  const bottomCut = heavySideV ? cutSmall(height) : cutLarge(height);

  // Rotação mais expressiva (2.8° a 5.8°) para quebrar alinhamento de grade PDQ
  const angleSign = integer(0, 1) === 1 ? 1 : -1;
  const angle = Number((angleSign * decimal(2.8, 5.8, 2)).toFixed(2));

  // Inclinação de perspectiva (shear/affine) simulando ângulo diferente da câmera
  const skewX = decimal(-0.045, 0.045, 3);
  const skewY = decimal(-0.035, 0.035, 3);

  const device = buildDeviceProfile();

  const whiteBalance = pick([
    { r: 1.07, g: 1.01, b: 0.91 }, // Sol forte quente
    { r: 0.92, g: 0.99, b: 1.09 }, // Dia nublado frio
    { r: 1.06, g: 0.97, b: 0.93 }, // Fim de tarde dourado
    { r: 0.95, g: 1.04, b: 0.98 }  // Sombra urbana
  ]);

  const parameters = {
    deviceOs: device.os,
    deviceModel: device.exif.IFD0.Model,
    fileName: device.fileName,
    flip: integer(0, 1) === 1,
    angle,
    skewX,
    skewY,
    left: leftCut,
    right: rightCut,
    top: topCut,
    bottom: bottomCut,
    contrast: decimal(0.85, 1.18, 3),
    brightnessOffset: decimal(-12.0, 12.0, 2),
    saturation: decimal(0.82, 1.20, 3),
    brightness: decimal(0.89, 1.11, 3),
    hue: integer(-14, 14),
    gamma: decimal(1.0, 1.16, 2),
    claheSlope: integer(1, 3),
    noiseIntensity: integer(7, 14),
    sigma: decimal(0.45, 0.85, 2),
    quality: integer(74, 89),
    chromaSubsampling: '4:2:0'
  };

  const radians = Math.abs(parameters.angle) * Math.PI / 180;
  const zoom = Math.max(
    (width * Math.cos(radians) + height * Math.sin(radians)) / width,
    (height * Math.cos(radians) + width * Math.sin(radians)) / height
  ) + 0.06;

  let transformed = openImage(base);
  if (parameters.flip) transformed = transformed.flop();

  const rotated = await transformed
    .affine([1, skewX, skewY, 1], { background: '#ffffff', interpolator: sharp.interpolators.bicubic })
    .resize(Math.ceil(width * zoom), Math.ceil(height * zoom), { fit: 'fill' })
    .rotate(parameters.angle, { background: '#ffffff' })
    .png({ compressionLevel: 1 })
    .toBuffer({ resolveWithObject: true });

  const left = Math.max(0, Math.floor((rotated.info.width - width) / 2) + parameters.left);
  const top = Math.max(0, Math.floor((rotated.info.height - height) / 2) + parameters.top);
  const cropWidth = Math.max(50, Math.min(width - parameters.left - parameters.right, rotated.info.width - left));
  const cropHeight = Math.max(50, Math.min(height - parameters.top - parameters.bottom, rotated.info.height - top));

  const scaleW = decimal(0.94, 1.05, 3);
  const scaleH = decimal(0.94, 1.05, 3);
  const rawW = Math.max(50, Math.round(cropWidth * scaleW));
  const rawH = Math.max(50, Math.round(cropHeight * scaleH));
  const outputWidth = rawW % 2 === 0 ? rawW : rawW - 1;
  const outputHeight = rawH % 2 === 0 ? rawH : rawH - 1;

  const noiseBuffer = await buildSensorNoiseBuffer(outputWidth, outputHeight, parameters.noiseIntensity);
  const output = await openImage(rotated.data)
    .extract({ left, top, width: cropWidth, height: cropHeight })
    .resize(outputWidth, outputHeight, { fit: 'fill' })
    .clahe({ width: 32, height: 32, maxSlope: parameters.claheSlope })
    .gamma(parameters.gamma)
    .linear(
      [parameters.contrast * whiteBalance.r, parameters.contrast * whiteBalance.g, parameters.contrast * whiteBalance.b],
      [parameters.brightnessOffset, parameters.brightnessOffset, parameters.brightnessOffset]
    )
    .modulate({ brightness: parameters.brightness, saturation: parameters.saturation, hue: parameters.hue })
    .composite([{ input: noiseBuffer, blend: 'overlay' }])
    .sharpen({ sigma: parameters.sigma, m1: 0.1, m2: 0.5 })
    .withExif(device.exif)
    .jpeg({ quality: parameters.quality, chromaSubsampling: parameters.chromaSubsampling, mozjpeg: true })
    .toBuffer();

  const directory = path.join(TEMP_ROOT, process.pid + '-' + crypto.randomUUID());
  await fs.mkdir(directory);
  const absPath = path.join(directory, device.fileName);
  try {
    await fs.writeFile(absPath, output, { flag: 'wx' });
  } catch (error) {
    await safeRemoveJob(directory);
    throw error;
  }

  const metadata = {
    sourceSha256: sha256(original),
    outputSha256: sha256(output),
    sourceBytes: original.length,
    outputBytes: output.length,
    sourceWidth: width,
    sourceHeight: height,
    width: outputWidth,
    height: outputHeight,
    elapsedMs: Date.now() - startedAt,
    sharpVersion: sharp.versions.sharp,
    parameters
  };
  emit(options, 'photo_sharp_prepared', metadata);
  return { absPath, metadata, cleanup: () => safeRemoveJob(directory) };
}

async function withPreparedPhoto(sourcePath, usePhoto, options = {}) {
  const preparation = preparationTail.then(() => preparePhoto(sourcePath, options));
  preparationTail = preparation.catch(() => {});
  let prepared;
  try {
    prepared = await preparation;
    return await usePhoto(prepared);
  } catch (error) {
    emit(options, 'photo_sharp_failed', {
      phase: prepared ? 'upload' : 'processing',
      error: String(error.message || error).slice(0, 180)
    });
    throw error;
  } finally {
    if (prepared) {
      try {
        await prepared.cleanup();
        emit(options, 'photo_sharp_cleaned', { ok: true });
      } catch (error) {
        emit(options, 'photo_sharp_cleaned', {
          ok: false,
          error: String(error.message || error).slice(0, 180)
        });
      }
    }
  }
}

module.exports = { withPreparedPhoto };
