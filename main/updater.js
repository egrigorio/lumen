// Atualização automática a partir do GitHub (o app não é assinado nem distribuído, então ele mesmo se gera).
//
// Fluxo: o app empacotado sabe de que commit foi gerado (`build-info.json`, escrito por `npm run dist`).
// Em segundo plano compara com o branch configurado no GitHub; se houver commit novo, atualiza um clone
// próprio em userData/updater/source, roda `npm ci` (se o lockfile mudou) e `npm run dist`. Só quando o
// novo Lumen.app está pronto o renderer recebe `ready` e mostra "Reiniciar para atualizar". Ao clicar,
// um script destacado espera o app fechar, troca o bundle no lugar e reabre.
const { app } = require('electron');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const CHECK_DELAY = 15 * 1000;
const CHECK_EVERY = 30 * 60 * 1000;
const STEP_TIMEOUT = 15 * 60 * 1000;

const pkg = require('../package.json');
const CONFIG = {
  repo: process.env.LUMEN_UPDATE_REPO || pkg.lumenUpdater?.repo,
  branch: process.env.LUMEN_UPDATE_BRANCH || pkg.lumenUpdater?.branch || 'main',
};

function readBuildInfo() {
  try { return JSON.parse(fs.readFileSync(path.join(__dirname, 'build-info.json'), 'utf8')); } catch { return null; }
}

// Apps abertos pelo Finder herdam um PATH mínimo, sem o Homebrew: completamos com os lugares usuais.
const PATH = process.platform === 'darwin'
  ? [...new Set(['/opt/homebrew/bin', '/usr/local/bin', ...(process.env.PATH || '').split(path.delimiter), '/usr/bin', '/bin', '/usr/sbin', '/sbin'].filter(Boolean))].join(path.delimiter)
  : (process.env.PATH || '');

class Updater {
  constructor({ onStatus }) {
    this.onStatus = onStatus;
    this.info = readBuildInfo();
    this.dir = path.join(app.getPath('userData'), 'updater');
    this.source = path.join(this.dir, 'source');
    this.logFile = path.join(this.dir, 'update.log');
    this.bundle = process.env.LUMEN_UPDATE_TARGET || path.resolve(process.execPath, '../../..');
    this.status = { state: 'idle' };
    this.busy = null;
    this.timer = null;
    const isMac = process.platform === 'darwin';
    const enabled = Boolean(isMac && this.info?.commit && CONFIG.repo && this.bundle.endsWith('.app') && (app.isPackaged || process.env.LUMEN_UPDATE_TARGET));
    if (!enabled) {
      this.status = {
        state: 'disabled',
        reason: !isMac
          ? 'atualização automática local disponível apenas no macOS; baixe novas versões pelo GitHub Releases'
          : !this.info ? 'sem build-info (modo de desenvolvimento)' : 'configuração ausente',
      };
    }
  }

  get enabled() { return this.status.state !== 'disabled'; }

  start() {
    if (!this.enabled) return;
    setTimeout(() => this.check().catch(() => {}), CHECK_DELAY);
    this.timer = setInterval(() => this.check().catch(() => {}), CHECK_EVERY);
  }

  setStatus(status) {
    this.status = { ...status, current: this.info?.commit || null };
    this.onStatus?.(this.status);
  }

  async log(line) {
    try { await fsp.appendFile(this.logFile, `[${new Date().toISOString()}] ${line}\n`); } catch {}
  }

  run(cmd, args, cwd) {
    return new Promise((resolve, reject) => {
      const env = { ...process.env, PATH, CI: '1' };
      delete env.ELECTRON_RUN_AS_NODE;
      const child = spawn(cmd, args, { cwd, env });
      let out = '';
      const keep = (d) => { out = (out + d).slice(-20000); };
      child.stdout.on('data', keep);
      child.stderr.on('data', keep);
      const timer = setTimeout(() => { child.kill('SIGKILL'); }, STEP_TIMEOUT);
      child.on('error', (err) => { clearTimeout(timer); reject(err); });
      child.on('close', (code) => {
        clearTimeout(timer);
        this.log(`$ ${cmd} ${args.join(' ')} → ${code}\n${out.trim().split('\n').slice(-30).join('\n')}`);
        if (code === 0) resolve(out.trim());
        else reject(new Error(`${cmd} ${args[0] || ''} falhou (código ${code}). Detalhes em ${this.logFile}`));
      });
    });
  }

  // Verifica e, se houver commit novo, já prepara a nova versão. `manual` só muda o que é informado.
  check({ manual = false } = {}) {
    if (!this.enabled) return Promise.resolve(this.status);
    if (this.busy) return this.busy;
    this.busy = (async () => {
      try {
        await fsp.mkdir(this.dir, { recursive: true });
        await fsp.writeFile(this.logFile, '');
        if (this.status.state !== 'ready') this.setStatus({ state: 'checking', manual });
        const remote = (await this.run('git', ['ls-remote', CONFIG.repo, `refs/heads/${CONFIG.branch}`], this.dir)).split(/\s+/)[0];
        if (!remote) throw new Error(`Branch ${CONFIG.branch} não encontrado em ${CONFIG.repo}`);
        if (remote === this.info.commit) { this.setStatus({ state: 'idle', upToDate: true, manual }); return this.status; }
        if (this.status.state === 'ready' && this.status.commit === remote) return this.status;
        await this.sync();
        if (!(await this.isNewer(remote))) { this.setStatus({ state: 'idle', upToDate: true, manual }); return this.status; }
        this.setStatus({ state: 'preparing', commit: remote, manual });
        const appPath = await this.prepare(remote);
        this.setStatus({ state: 'ready', commit: remote, appPath, message: await this.commitMessage() });
      } catch (err) {
        await this.log(`ERRO: ${err.stack || err.message}`);
        this.setStatus({ state: 'error', error: err.message, manual });
      } finally {
        this.busy = null;
      }
      return this.status;
    })();
    return this.busy;
  }

  // Clone exclusivo do atualizador, sempre com o branch remoto em dia.
  async sync() {
    const src = this.source;
    if (!fs.existsSync(path.join(src, '.git'))) {
      await fsp.rm(src, { recursive: true, force: true });
      await this.run('git', ['clone', '--quiet', '--branch', CONFIG.branch, '--single-branch', CONFIG.repo, src], this.dir);
    }
    await this.run('git', ['fetch', '--quiet', 'origin', CONFIG.branch], src);
  }

  // Só atualiza para frente: o commit instalado precisa estar no histórico do remoto. Se não estiver
  // (build feito de outro branch, ou PR juntado com squash), vale a data: o commit remoto precisa ser
  // mais recente que o build. Assim um build de um branch novo nunca "volta" para o main antigo.
  async isNewer(remote) {
    const src = this.source;
    const current = this.info.commit;
    const ok = (args) => this.run('git', args, src).then(() => true, () => false);
    if (await ok(['merge-base', '--is-ancestor', current, remote])) return true;
    if (await ok(['merge-base', '--is-ancestor', remote, current])) return false;
    const remoteTime = Number(await this.run('git', ['log', '-1', '--format=%ct', remote], src)) * 1000;
    const builtAt = Date.parse(this.info.builtAt) || 0;
    return remoteTime > builtAt;
  }

  async prepare(commit) {
    const src = this.source;
    // Clone exclusivo do atualizador: pode ser forçado para o commit remoto sem cuidado com mudanças locais.
    await this.run('git', ['reset', '--quiet', '--hard', commit], src);
    await this.run('git', ['clean', '-fdq', '-e', 'node_modules'], src);

    const lock = await fsp.readFile(path.join(src, 'package-lock.json')).catch(() => Buffer.from(''));
    const lockHash = crypto.createHash('sha256').update(lock).digest('hex');
    const marker = path.join(this.dir, 'lock.sha256');
    const previous = await fsp.readFile(marker, 'utf8').catch(() => '');
    if (previous !== lockHash || !fs.existsSync(path.join(src, 'node_modules'))) {
      await this.run('npm', ['ci', '--no-audit', '--no-fund'], src);
      await fsp.writeFile(marker, lockHash);
    }
    await this.run('npm', ['run', 'dist'], src);

    const dist = path.join(src, 'dist');
    for (const sub of await fsp.readdir(dist)) {
      const candidate = path.join(dist, sub, 'Lumen.app');
      if (fs.existsSync(path.join(candidate, 'Contents', 'Resources', 'app.asar'))) return candidate;
    }
    throw new Error('O build terminou, mas Lumen.app não foi encontrado em dist/.');
  }

  async commitMessage() {
    try { return await this.run('git', ['log', '-1', '--format=%s'], this.source); } catch { return ''; }
  }

  // Troca o bundle depois que este processo sair e reabre o app.
  async apply() {
    if (this.status.state !== 'ready') throw new Error('Nenhuma atualização pronta.');
    const { appPath } = this.status;
    if (!fs.existsSync(appPath)) throw new Error('A versão preparada não existe mais; procure atualizações de novo.');
    const parent = path.dirname(this.bundle);
    await fsp.access(parent, fs.constants.W_OK).catch(() => { throw new Error(`Sem permissão para escrever em ${parent}.`); });
    const script = path.join(this.dir, 'apply.sh');
    await fsp.writeFile(script, `#!/bin/bash
# Gerado pelo Lumen: troca o app pela versão nova depois que o processo atual terminar.
PID="$1"; SRC="$2"; DEST="$3"
for _ in $(seq 1 150); do kill -0 "$PID" 2>/dev/null || break; sleep 0.2; done
STAGE="$DEST.new-$$"
rm -rf "$STAGE"
if ditto "$SRC" "$STAGE"; then
  rm -rf "$DEST.old"
  if mv "$DEST" "$DEST.old" && mv "$STAGE" "$DEST"; then
    rm -rf "$DEST.old"
  else
    [ -d "$DEST" ] || mv "$DEST.old" "$DEST"
    rm -rf "$STAGE"
  fi
fi
open "$DEST"
`, { mode: 0o755 });
    await this.log(`Aplicando ${this.status.commit} em ${this.bundle}`);
    const child = spawn('/bin/bash', [script, String(process.pid), appPath, this.bundle], { detached: true, stdio: 'ignore' });
    child.unref();
    setTimeout(() => app.quit(), 100);
  }
}

module.exports = { Updater };
