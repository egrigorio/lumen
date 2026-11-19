// Compila documentos Typst (.typ) para PDF com o CLI `typst`, para a pré-visualização no Lumen.
// Nada é gravado no vault: o PDF vai para uma pasta temporária, é lido e apagado.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const TIMEOUT_MS = 60_000;
const MAX_ERROR = 8000;

// Processos abertos pelo Finder não têm o Homebrew no PATH: procura nos lugares comuns.
function findTypst() {
  const home = os.homedir();
  const candidates = ['/opt/homebrew/bin/typst', '/usr/local/bin/typst', path.join(home, '.cargo/bin/typst'), path.join(home, '.local/bin/typst')];
  for (const dir of (process.env.PATH || '').split(':')) if (dir) candidates.push(path.join(dir, 'typst'));
  return candidates.find((c) => { try { fs.accessSync(c, fs.constants.X_OK); return true; } catch { return false; } }) || null;
}

// `abs`: arquivo .typ; `root`: raiz do projeto Typst (o vault), para `#import` e imagens em pastas vizinhas.
// Devolve { ok: true, pdf } | { ok: false, missing: true } | { ok: false, error }.
async function compileTypst(abs, root) {
  if (!/\.typ$/i.test(abs)) throw new Error('Só é possível compilar arquivos .typ.');
  const bin = findTypst();
  if (!bin) return { ok: false, missing: true };
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'lumen-typst-'));
  const out = path.join(dir, 'out.pdf');
  try {
    const { code, stderr } = await new Promise((resolve, reject) => {
      const child = spawn(bin, ['compile', '--root', root || path.dirname(abs), '--diagnostic-format', 'short', abs, out], {
        cwd: path.dirname(abs),
        env: { ...process.env, PATH: `${path.dirname(bin)}:/opt/homebrew/bin:/usr/local/bin:${process.env.PATH || ''}` },
        stdio: ['ignore', 'ignore', 'pipe'],
      });
      let err = '';
      child.stderr.on('data', (d) => { if (err.length < MAX_ERROR * 2) err += d; });
      const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('A compilação do Typst demorou demais (mais de 60 s).')); }, TIMEOUT_MS);
      child.on('error', (e) => { clearTimeout(timer); reject(e); });
      child.on('close', (c) => { clearTimeout(timer); resolve({ code: c, stderr: err }); });
    });
    if (code !== 0) {
      // Caminhos absolutos da máquina não ajudam o usuário: mostra relativo à raiz.
      const msg = stderr.split(`${root}/`).join('').trim().slice(0, MAX_ERROR);
      return { ok: false, error: msg || `typst terminou com código ${code}.` };
    }
    return { ok: true, pdf: await fsp.readFile(out) };
  } finally {
    fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

module.exports = { findTypst, compileTypst };
