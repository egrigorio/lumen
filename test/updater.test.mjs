import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { Updater, formatUpdaterError } = require('../main/updater.js');

function makeFakeApp({ isPackaged = true, version = '0.2.0', userData } = {}) {
  const dir = userData || fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-updater-test-'));
  return {
    dir,
    isPackaged,
    getPath: () => dir,
    getVersion: () => version,
    quit: () => {},
  };
}

function makeFakeAutoUpdater({ onCheck } = {}) {
  const ee = new EventEmitter();
  ee.autoDownload = false;
  ee.autoInstallOnAppQuit = false;
  ee.quitCalls = [];
  ee.checkCalls = 0;
  ee.checkForUpdates = async () => {
    ee.checkCalls += 1;
    if (onCheck) return onCheck(ee);
    return null;
  };
  ee.quitAndInstall = (isSilent, isForceRunAfter) => {
    ee.quitCalls.push({ isSilent, isForceRunAfter });
  };
  return ee;
}

test('Updater seleciona estratégia correta por plataforma e modo de empacotamento', () => {
  const winApp = makeFakeApp({ isPackaged: true });
  const winDevApp = makeFakeApp({ isPackaged: false });
  const macApp = makeFakeApp({ isPackaged: true });
  const linuxApp = makeFakeApp({ isPackaged: true });

  try {
    const au = makeFakeAutoUpdater();
    const winUp = new Updater({ platform: 'win32', electronApp: winApp, autoUpdater: au, buildInfo: null });
    assert.equal(winUp.strategy, 'electron-updater');
    assert.equal(winUp.enabled, true);
    assert.equal(au.autoDownload, true);
    assert.equal(au.autoInstallOnAppQuit, true);

    const winDev = new Updater({ platform: 'win32', electronApp: winDevApp, autoUpdater: makeFakeAutoUpdater(), buildInfo: null });
    assert.equal(winDev.strategy, 'disabled');
    assert.equal(winDev.enabled, false);
    assert.equal(winDev.status.state, 'disabled');

    const macUp = new Updater({
      platform: 'darwin',
      electronApp: macApp,
      buildInfo: { commit: 'abc1234', builtAt: '2026-11-28T00:00:00.000Z' },
      env: { LUMEN_UPDATE_TARGET: '/Applications/Lumen.app' },
    });
    assert.equal(macUp.strategy, 'macos-git');
    assert.equal(macUp.enabled, true);

    const linuxUp = new Updater({ platform: 'linux', electronApp: linuxApp, buildInfo: null });
    assert.equal(linuxUp.strategy, 'disabled');
    assert.equal(linuxUp.enabled, false);
  } finally {
    for (const a of [winApp, winDevApp, macApp, linuxApp]) fs.rmSync(a.dir, { recursive: true, force: true });
  }
});

test('Updater no Windows mapeia ciclo de eventos do electron-updater e aplica com quitAndInstall', async () => {
  const app = makeFakeApp({ isPackaged: true });
  const seen = [];
  const au = makeFakeAutoUpdater({
    onCheck: (emitter) => {
      emitter.emit('checking-for-update');
      emitter.emit('update-available', { version: '0.3.0' });
      emitter.emit('download-progress', { percent: 42.4 });
      emitter.emit('update-downloaded', { version: '0.3.0' });
    },
  });

  try {
    const up = new Updater({
      platform: 'win32',
      electronApp: app,
      autoUpdater: au,
      buildInfo: null,
      onStatus: (st) => seen.push(st),
    });

    await assert.rejects(() => up.apply(), /Nenhuma atualização pronta/);

    const final = await up.check({ manual: true });
    assert.equal(au.checkCalls, 1);
    assert.equal(final.state, 'ready');
    assert.equal(final.version, '0.3.0');
    assert.equal(final.message, 'v0.3.0');
    assert.ok(seen.some((s) => s.state === 'checking'));
    assert.ok(seen.some((s) => s.state === 'preparing' && s.version === '0.3.0'));
    assert.ok(seen.some((s) => s.state === 'preparing' && s.percent === 42));
    assert.ok(seen.some((s) => s.state === 'ready' && s.version === '0.3.0'));

    await up.apply();
    assert.deepEqual(au.quitCalls, [{ isSilent: false, isForceRunAfter: true }]);
  } finally {
    fs.rmSync(app.dir, { recursive: true, force: true });
  }
});

test('Updater no Windows trata update-not-available e erros de rede/404 sem derrubar o app', async () => {
  const app = makeFakeApp({ isPackaged: true });
  try {
    const auUpToDate = makeFakeAutoUpdater({
      onCheck: (emitter) => {
        emitter.emit('checking-for-update');
        emitter.emit('update-not-available');
      },
    });
    const up1 = new Updater({ platform: 'win32', electronApp: app, autoUpdater: auUpToDate, buildInfo: null });
    const st1 = await up1.check({ manual: true });
    assert.equal(st1.state, 'idle');
    assert.equal(st1.upToDate, true);
    assert.equal(st1.manual, true);

    const auFail = makeFakeAutoUpdater({
      onCheck: async () => { throw new Error('HttpError: 404 Cannot find latest.yml'); },
    });
    const up2 = new Updater({ platform: 'win32', electronApp: app, autoUpdater: auFail, buildInfo: null });
    const st2 = await up2.check({ manual: true });
    assert.equal(st2.state, 'error');
    assert.match(st2.error, /GitHub Releases/);
  } finally {
    fs.rmSync(app.dir, { recursive: true, force: true });
  }
});

test('formatUpdaterError produz mensagens amigáveis para rede, GitHub Releases e ausência de git/npm no Mac', () => {
  const enoent = Object.assign(new Error('spawn git ENOENT'), { code: 'ENOENT' });
  assert.match(formatUpdaterError(enoent), /github\.com\/egrigorio\/lumen\/releases/);

  const netErr = Object.assign(new Error('getaddrinfo ENOTFOUND github.com'), { code: 'ENOTFOUND' });
  assert.match(formatUpdaterError(netErr), /Sem conexão/);

  assert.match(formatUpdaterError(new Error('HttpError: 404 Not Found')), /GitHub Releases/);
});
