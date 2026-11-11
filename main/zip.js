'use strict';

// Read-only helpers for zip archives, built on yauzl.
// Every function opens the archive itself and closes it when it is done
// (or, for streams, when the stream ends, errors or is destroyed).

const yauzl = require('yauzl');

const OPEN_ERROR = 'Não foi possível ler o arquivo zip.';

function isJunk(name) {
  if (name.startsWith('__MACOSX/')) return true;
  const segments = name.split('/').filter(Boolean);
  return segments[segments.length - 1] === '.DS_Store';
}

function isUnsafeName(name) {
  if (typeof name !== 'string') return true;
  if (name.startsWith('/') || name.includes('\\')) return true;
  return name.split('/').includes('..');
}

function openZip(zipPath) {
  return new Promise((resolve, reject) => {
    try {
      yauzl.open(zipPath, { lazyEntries: true, autoClose: false }, (err, zipfile) => {
        if (err || !zipfile) return reject(new Error(OPEN_ERROR));
        resolve(zipfile);
      });
    } catch (_) {
      reject(new Error(OPEN_ERROR));
    }
  });
}

// Returns an idempotent close function for a yauzl ZipFile.
function makeCloser(zipfile) {
  let closed = false;
  return () => {
    if (closed) return;
    closed = true;
    try {
      zipfile.close();
    } catch (_) {
      // already closed
    }
  };
}

// Drops an incomplete UTF-8 sequence at the end of a buffer (after truncation).
function trimPartialUtf8(buf) {
  let i = buf.length - 1;
  let back = 0;
  while (i >= 0 && back < 3 && (buf[i] & 0xc0) === 0x80) {
    i--;
    back++;
  }
  if (i < 0 || (buf[i] & 0xc0) === 0x80) return buf;
  const lead = buf[i];
  const need = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1;
  return buf.length - i < need ? buf.subarray(0, i) : buf;
}

// Lists the entries of a zip archive (junk and unsafe names are skipped).
async function listEntries(zipPath, { limit = 5000 } = {}) {
  const zipfile = await openZip(zipPath);
  const close = makeCloser(zipfile);

  return new Promise((resolve, reject) => {
    const entries = [];
    let truncated = false;
    let settled = false;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      close();
      resolve(result);
    };
    const fail = () => {
      if (settled) return;
      settled = true;
      close();
      reject(new Error(OPEN_ERROR));
    };

    zipfile.on('error', fail);
    zipfile.on('end', () => {
      entries.sort((a, b) => a.name.localeCompare(b.name, 'pt', { numeric: true }));
      finish({ entries, truncated });
    });
    zipfile.on('entry', (entry) => {
      const name = entry.fileName;
      if (isJunk(name) || isUnsafeName(name)) return zipfile.readEntry();
      if (entries.length >= limit) {
        truncated = true;
        entries.sort((a, b) => a.name.localeCompare(b.name, 'pt', { numeric: true }));
        return finish({ entries, truncated });
      }
      entries.push({
        name,
        size: entry.uncompressedSize,
        compressedSize: entry.compressedSize,
        dir: name.endsWith('/'),
      });
      zipfile.readEntry();
    });

    zipfile.readEntry();
  });
}

// Opens ONE entry for reading. The zip is closed when the stream ends, errors or is destroyed.
async function openEntry(zipPath, entryName) {
  if (isUnsafeName(entryName)) throw new Error('Entrada inválida.');

  const zipfile = await openZip(zipPath);
  const close = makeCloser(zipfile);

  return new Promise((resolve, reject) => {
    let done = false;
    const fail = (err) => {
      if (done) return;
      done = true;
      close();
      reject(err);
    };

    zipfile.on('error', () => fail(new Error(OPEN_ERROR)));
    zipfile.on('end', () => fail(new Error('Entrada não encontrada no zip.')));
    zipfile.on('entry', (entry) => {
      if (entry.fileName !== entryName) return zipfile.readEntry();
      if (entry.fileName.endsWith('/')) return fail(new Error('A entrada é uma pasta.'));
      if (entry.isEncrypted()) return fail(new Error('Entrada protegida por senha.'));

      zipfile.openReadStream(entry, (err, stream) => {
        if (err || !stream) return fail(new Error(OPEN_ERROR));
        done = true;
        stream.on('end', close);
        stream.on('error', close);
        stream.on('close', close);
        resolve({ stream, size: entry.uncompressedSize });
      });
    });

    zipfile.readEntry();
  });
}

// Reads one entry fully as UTF-8 text, buffering at most maxBytes.
async function readEntryText(zipPath, entryName, { maxBytes = 2 * 1024 * 1024 } = {}) {
  const { stream, size } = await openEntry(zipPath, entryName);

  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let truncated = false;
    let settled = false;

    const finish = () => {
      if (settled) return;
      settled = true;
      let buf = Buffer.concat(chunks, total);
      if (truncated) buf = trimPartialUtf8(buf);
      resolve({ text: buf.toString('utf8'), truncated, size });
    };
    const fail = () => {
      if (settled) return;
      settled = true;
      stream.destroy();
      reject(new Error(OPEN_ERROR));
    };

    stream.on('data', (chunk) => {
      if (settled) return;
      if (total + chunk.length > maxBytes) {
        const room = Math.max(0, maxBytes - total);
        if (room > 0) chunks.push(chunk.subarray(0, room));
        total += room;
        truncated = true;
        stream.destroy();
        return finish();
      }
      chunks.push(chunk);
      total += chunk.length;
    });
    stream.on('end', finish);
    stream.on('error', fail);
  });
}

module.exports = { listEntries, openEntry, readEntryText };
