// Conversão de imagens HEIC/HEIF para JPEG.
// No macOS usa `sips` nativo (rápido e com suporte completo da ImageIO/EXIF);
// no Windows/Linux (ou como fallback) usa `heic-convert` (WASM/JS puro).
const { execFile: execFileCb } = require('node:child_process');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFileCb);

const MAX_HEIC_BYTES = 32 * 1024 * 1024;
const SIPS_BIN = '/usr/bin/sips';
const SIPS_TIMEOUT_MS = 20000;

async function convertWithSips(buffer, { maxDim, quality, execFile }) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'lumen-heic-'));
  const inPath = path.join(dir, 'input.heic');
  const outPath = path.join(dir, 'output.jpg');
  try {
    await fsp.writeFile(inPath, buffer);
    const args = ['-s', 'format', 'jpeg', '-s', 'formatOptions', String(quality)];
    if (Number.isFinite(maxDim) && maxDim > 0) {
      args.push('-Z', String(Math.round(maxDim)));
    }
    args.push(inPath, '--out', outPath);
    await execFile(SIPS_BIN, args, { timeout: SIPS_TIMEOUT_MS });
    return await fsp.readFile(outPath);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

async function convertHeicToJpeg(input, {
  maxDim = 1600,
  quality = 88,
  platform = process.platform,
  execFile = execFileAsync,
  heicConvert = null,
} = {}) {
  const buffer = Buffer.isBuffer(input) ? input : Buffer.from(input || '');
  if (!buffer.length) throw new Error('Empty HEIC image.');
  if (buffer.length > MAX_HEIC_BYTES) {
    throw new Error('HEIC image exceeds maximum allowed size (32 MB).');
  }

  let jpegBuffer = null;
  let sipsErr = null;

  if (platform === 'darwin') {
    try {
      jpegBuffer = await convertWithSips(buffer, { maxDim, quality, execFile });
    } catch (err) {
      sipsErr = err;
    }
  }

  if (!jpegBuffer || !jpegBuffer.length) {
    try {
      const convert = heicConvert || require('heic-convert');
      const out = await convert({
        buffer,
        format: 'JPEG',
        quality: Math.max(0.1, Math.min(1, quality / 100)),
      });
      jpegBuffer = Buffer.isBuffer(out) ? out : Buffer.from(out);
    } catch (err) {
      const detail = err?.message || sipsErr?.message || 'Unknown error';
      throw new Error(`Could not convert HEIC image: ${detail}`);
    }
  }

  if (!jpegBuffer || !jpegBuffer.length) {
    throw new Error('Could not convert HEIC image: empty output.');
  }

  return {
    data: jpegBuffer.toString('base64'),
    mimeType: 'image/jpeg',
  };
}

module.exports = { convertHeicToJpeg, MAX_HEIC_BYTES };
