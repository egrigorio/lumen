// Gerencia versão e autenticação in-app do Antigravity CLI (`agy`) via ACP (`oauth-personal` / `logout`).
const { execFile, spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);

let versionCache = null; // { bin, mtimeMs, version }

async function getAgyVersion(bin, { timeoutMs = 4000 } = {}) {
  if (!bin) return null;
  let mtimeMs = 0;
  try {
    mtimeMs = fs.statSync(bin).mtimeMs;
  } catch {
    return null;
  }
  if (versionCache && versionCache.bin === bin && versionCache.mtimeMs === mtimeMs) {
    return versionCache.version;
  }
  try {
    const { stdout } = await execFileAsync(bin, ['--version'], {
      timeout: timeoutMs,
      env: {
        ...process.env,
        AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
        PATH: `${path.dirname(bin)}:/opt/homebrew/bin:/usr/local/bin:${process.env.PATH || ''}`,
      },
    });
    const version = /(\d+\.\d+\.\d+)/.exec(String(stdout || ''))?.[1] || null;
    versionCache = { bin, mtimeMs, version };
    return version;
  } catch {
    return null;
  }
}

function clearVersionCache() {
  versionCache = null;
}

class AgyAuth {
  constructor() {
    this.active = null; // { child, cancel }
  }

  isSigningIn() {
    return Boolean(this.active);
  }

  cancelSignIn() {
    if (!this.active) return false;
    this.active.cancel();
    return true;
  }

  async signIn({ bin, timeoutMs = 5 * 60_000 } = {}) {
    if (!bin) throw new Error('Antigravity CLI (agy) não encontrado. Instale-o primeiro.');
    if (this.active) return this.active.promise;

    let cancelFn;
    const promise = new Promise((resolve, reject) => {
      const child = spawn(bin, ['acp'], {
        cwd: os.tmpdir(),
        env: {
          ...process.env,
          AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
          PATH: `${path.dirname(bin)}:/opt/homebrew/bin:/usr/local/bin:${process.env.PATH || ''}`,
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      let settled = false;
      let buf = '';
      let stderr = '';
      let seq = 0;

      const cleanup = () => {
        clearTimeout(timer);
        if (this.active?.child === child) this.active = null;
        if (child.exitCode === null && !child.killed) {
          try { child.stdin.end(); } catch {}
          try { child.kill('SIGTERM'); } catch {}
          setTimeout(() => {
            if (child.exitCode === null) {
              try { child.kill('SIGKILL'); } catch {}
            }
          }, 1500).unref?.();
        }
      };

      const finish = (err, value) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (err) reject(err);
        else resolve(value);
      };

      cancelFn = () => {
        const err = new Error('Login cancelado.');
        err.code = 'cancelled';
        finish(err);
      };

      const timer = setTimeout(() => {
        const err = new Error('O login demorou demais e expirou. Tente novamente.');
        err.code = 'timeout';
        finish(err);
      }, timeoutMs);
      timer.unref?.();

      const send = (method, params) => {
        const id = ++seq;
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
        return id;
      };

      child.stderr.on('data', (d) => {
        if (stderr.length < 4096) stderr += d.toString('utf8');
      });
      child.on('error', (err) => finish(err));
      child.on('exit', (code) => {
        if (!settled) {
          const tail = stderr.trim().split('\n').pop();
          finish(new Error(tail || `O processo de login foi encerrado (código ${code ?? 'desconhecido'}).`));
        }
      });

      let initId = null;
      let authId = null;

      child.stdout.on('data', (d) => {
        buf += d.toString('utf8');
        let n;
        while ((n = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, n);
          buf = buf.slice(n + 1);
          if (!line.trim()) continue;
          let msg;
          try { msg = JSON.parse(line); } catch { continue; }
          if (msg.method && msg.id != null) {
            child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found' } })}\n`);
            continue;
          }
          if (msg.id === initId) {
            if (msg.error) {
              finish(new Error(msg.error.message || 'Falha ao iniciar autenticação do agy.'));
              return;
            }
            const methods = msg.result?.authMethods;
            if (Array.isArray(methods) && !methods.some((m) => m && m.id === 'oauth-personal')) {
              finish(new Error('Este Antigravity CLI não oferece login com conta Google (oauth-personal).'));
              return;
            }
            authId = send('authenticate', { methodId: 'oauth-personal' });
          } else if (msg.id === authId) {
            if (msg.error) {
              const raw = msg.error.data?.details || msg.error.message || 'Falha na autenticação.';
              finish(new Error(String(raw)));
              return;
            }
            finish(null, { authenticated: true });
          }
        }
      });

      initId = send('initialize', {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: 'lumen', title: 'Lumen', version: '0.2.0' },
      });

      this.active = { child, cancel: cancelFn, promise: null };
    });

    if (this.active) this.active.promise = promise;
    return promise;
  }

  async signOut({ bin, timeoutMs = 30_000 } = {}) {
    if (!bin) throw new Error('Antigravity CLI (agy) não encontrado.');
    return new Promise((resolve, reject) => {
      const child = spawn(bin, ['acp'], {
        cwd: os.tmpdir(),
        env: {
          ...process.env,
          AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
          PATH: `${path.dirname(bin)}:/opt/homebrew/bin:/usr/local/bin:${process.env.PATH || ''}`,
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      let settled = false;
      let buf = '';
      let seq = 0;

      const finish = (err, val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (child.exitCode === null && !child.killed) {
          try { child.stdin.end(); } catch {}
          try { child.kill('SIGTERM'); } catch {}
        }
        if (err) reject(err);
        else resolve(val);
      };

      const timer = setTimeout(() => finish(new Error('Tempo limite ao encerrar sessão do agy.')), timeoutMs);
      timer.unref?.();

      const send = (method, params) => {
        const id = ++seq;
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
        return id;
      };

      child.stderr.resume();
      child.on('error', (err) => finish(err));
      child.on('exit', () => {
        if (!settled) finish(new Error('O agy encerrou antes de concluir a saída da conta.'));
      });

      let initId = null;
      let logoutId = null;

      child.stdout.on('data', (d) => {
        buf += d.toString('utf8');
        let n;
        while ((n = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, n);
          buf = buf.slice(n + 1);
          if (!line.trim()) continue;
          let msg;
          try { msg = JSON.parse(line); } catch { continue; }
          if (msg.id === initId) {
            if (msg.error) return finish(new Error(msg.error.message || 'Falha ao iniciar saída.'));
            if (!msg.result?.agentCapabilities?.auth?.logout) {
              return finish(new Error('Esta versão do Antigravity CLI não suporta sair da conta pelo app.'));
            }
            logoutId = send('logout', {});
          } else if (msg.id === logoutId) {
            if (msg.error) return finish(new Error(msg.error.message || 'Não foi possível sair da conta.'));
            finish(null, { signedOut: true });
          }
        }
      });

      initId = send('initialize', {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      });
    });
  }
}

module.exports = { AgyAuth, getAgyVersion, clearVersionCache };
