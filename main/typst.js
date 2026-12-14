// Compila documentos Typst (.typ) para PDF com o CLI `typst`, para a pré-visualização no Lumen.
// Nada é gravado no vault: o PDF vai para uma pasta temporária, é lido e apagado.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { findBin, buildCliPath, spawnCli } = require('./ai');

const TIMEOUT_MS = 60_000;
const MAX_ERROR = 8000;

// Processos abertos pelo Finder não têm o Homebrew no PATH: procura nos lugares comuns.
function findTypst() {
  const home = os.homedir();
  const extra = process.platform === 'win32'
    ? [
      path.join(home, '.cargo', 'bin', 'typst'),
      process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links', 'typst'),
      process.env.USERPROFILE && path.join(process.env.USERPROFILE, 'scoop', 'shims', 'typst'),
    ]
    : ['/opt/homebrew/bin/typst', '/usr/local/bin/typst', path.join(home, '.cargo/bin/typst'), path.join(home, '.local/bin/typst')];
  return findBin('typst', extra);
}

// `abs`: arquivo .typ; `root`: raiz do projeto Typst (o vault), para `#import` e imagens em pastas vizinhas.
// Devolve { ok: true, pdf } | { ok: false, missing: true } | { ok: false, error }.
async function compileTypst(abs, root) {
  if (!/\.typ$/i.test(abs)) throw new Error('Only .typ files can be compiled.');
  const bin = findTypst();
  if (!bin) return { ok: false, missing: true };
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'lumen-typst-'));
  const out = path.join(dir, 'out.pdf');
  try {
    const { code, stderr } = await new Promise((resolve, reject) => {
      const child = spawnCli(bin, ['compile', '--root', root || path.dirname(abs), '--diagnostic-format', 'short', abs, out], {
        cwd: path.dirname(abs),
        env: { ...process.env, PATH: buildCliPath(bin) },
        stdio: ['ignore', 'ignore', 'pipe'],
      });
      let err = '';
      child.stderr.on('data', (d) => { if (err.length < MAX_ERROR * 2) err += d; });
      const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('Typst compilation took too long (over 60s).')); }, TIMEOUT_MS);
      child.on('error', (e) => { clearTimeout(timer); reject(e); });
      child.on('close', (c) => { clearTimeout(timer); resolve({ code: c, stderr: err }); });
    });
    if (code !== 0) {
      // Caminhos absolutos da máquina não ajudam o usuário: mostra relativo à raiz.
      let msg = stderr;
      const roots = [root];
      try { roots.unshift(fs.realpathSync(root)); } catch {} // o Typst usa o caminho real (ex.: /private/tmp)
      for (const r of new Set(roots.filter(Boolean))) {
        msg = msg.split(`${r}${path.sep}`).join('').split(`${r}/`).join('');
      }
      msg = msg.trim().slice(0, MAX_ERROR) || `typst exited with code ${code}.`;
      return { ok: false, error: msg, problem: classifyError(msg), canUpgrade: Boolean(brewFor(bin)) };
    }
    const pdf = await fsp.readFile(out).catch(() => null);
    if (!pdf?.length) return { ok: false, error: 'Typst finished without generating a PDF.', problem: { kind: 'other' } };
    return { ok: true, pdf };
  } finally {
    fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

// Reconhece os erros mais comuns para a tela poder explicar e oferecer uma saída.
function classifyError(msg) {
  const m = /requires Typst (\d+\.\d+(?:\.\d+)?) or newer \(current version is ([\d.]+)\)/i.exec(msg);
  if (m) return { kind: 'outdated', need: m[1], current: m[2] };
  if (/failed to download|failed to fetch|network|connection|dns|timed out|could not resolve/i.test(msg)) return { kind: 'network' };
  if (/package not found|failed to load package|package .* not found/i.test(msg)) return { kind: 'package' };
  if (/file not found|failed to load file/i.test(msg)) return { kind: 'file' };
  if (/unknown font family/i.test(msg)) return { kind: 'font' };
  return { kind: 'syntax' };
}

// O `brew` que instalou este typst (só quando o binário vem do Homebrew, no macOS/Linux).
function brewFor(bin) {
  if (process.platform === 'win32' || !bin) return null;
  let real = bin;
  try { real = fs.realpathSync(bin); } catch {}
  for (const prefix of ['/opt/homebrew', '/usr/local']) {
    if (real.startsWith(`${prefix}/Cellar/typst/`) || real.startsWith(`${prefix}/opt/typst/`)) {
      const brew = `${prefix}/bin/brew`;
      try { fs.accessSync(brew, fs.constants.X_OK); return brew; } catch { return null; }
    }
  }
  return null;
}

async function typstVersion(bin) {
  return new Promise((resolve) => {
    const child = spawnCli(bin, ['--version'], { stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.on('error', () => resolve(null));
    child.on('close', () => resolve(/(\d+\.\d+\.\d+)/.exec(out)?.[1] || null));
  });
}

// Atualiza o Typst com o Homebrew (`brew upgrade typst`). Só roda por clique do usuário.
async function upgradeTypst() {
  if (process.platform === 'win32') {
    throw new Error('On Windows, update Typst using the package manager it was installed with (e.g., winget or cargo).');
  }
  const bin = findTypst();
  const brew = brewFor(bin);
  if (!brew) throw new Error('This Typst installation was not installed via Homebrew. Update it using the same method you used to install it.');
  const before = await typstVersion(bin);
  const { code, output } = await new Promise((resolve, reject) => {
    const child = spawn(brew, ['upgrade', 'typst'], {
      env: { ...process.env, PATH: `${path.dirname(brew)}${path.delimiter}${process.env.PATH || ''}`, HOMEBREW_NO_AUTO_UPDATE: '', HOMEBREW_NO_ENV_HINTS: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    const keep = (d) => { out = (out + d).slice(-MAX_ERROR); };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('The update took too long (over 10 min).')); }, 10 * 60_000);
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (c) => { clearTimeout(timer); resolve({ code: c, output: out }); });
  });
  const after = await typstVersion(findTypst());
  if (code !== 0 && after === before) throw new Error(output.trim().split('\n').slice(-4).join('\n') || `brew exited with code ${code}.`);
  return { before, after };
}

module.exports = { findTypst, compileTypst, upgradeTypst, classifyError, brewFor };
