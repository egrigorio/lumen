// Gerenciador de Abas Vivas com CDP (webContents.debugger) na partição `persist:lumen-web`.
// Mantém abas persistentes entre turnos do agente, atravessa iframes (inclusive cross-origin) e Shadow DOM,
// realiza cliques/digitação reais via CDP e captura downloads (`will-download`) direto para o espaço ativo.
const fs = require('node:fs');
const path = require('node:path');
const { normalizeOrigin, isAuthRequiredResponse } = require('./web-auth');

const WEB_PARTITION = 'persist:lumen-web';
const MAX_TABS = 8;
const MAX_FRAMES = 12;
const MAX_REFS = 180;
const MAX_SNAPSHOT_TEXT = 20000;
const MAX_SCRIPT_RESULT_CHARS = 30000;

function validateHttpUrl(rawUrl) {
  let u;
  try {
    u = new URL(String(rawUrl || '').trim());
  } catch {
    throw new Error('URL inválida. Informe um endereço começando com http:// ou https://.');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new Error(`Protocolo não permitido (${u.protocol}). Apenas http:// e https:// são aceitos.`);
  }
  return u.toString();
}

// Script executado em cada frame (top-level e iframes, atravessando Shadow DOM) via CDP Runtime.
const FRAME_EXTRACT_SCRIPT = `(() => {
  const MAX_LOCAL_REFS = 90;
  const roots = [];
  const seenRoots = new Set();
  const collectRoots = (root) => {
    if (!root || seenRoots.has(root)) return;
    seenRoots.add(root);
    roots.push(root);
    try {
      for (const el of root.querySelectorAll('*')) {
        if (el.shadowRoot) collectRoots(el.shadowRoot);
      }
    } catch {}
  };
  collectRoots(document);

  let hasPasswordInput = false;
  const textChunks = [];
  const collectText = (node) => {
    if (!node) return;
    if (node.nodeType === 3) {
      const t = node.nodeValue?.replace(/\\s+/g, ' ').trim();
      if (t) textChunks.push(t);
      return;
    }
    if (node.nodeType !== 1 && node.nodeType !== 11) return;
    if (node.nodeType === 1) {
      const tag = node.tagName;
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || node.hidden) return;
      if (node.shadowRoot) collectText(node.shadowRoot);
    }
    for (const child of node.childNodes) collectText(child);
  };
  if (document.body) collectText(document.body);

  const items = [];
  const seenEls = new Set();
  const ROLE_SELECTOR = 'a[href], button, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="treeitem"], [role="checkbox"], [role="radio"], input, select, textarea, [tabindex]';
  const inferRole = (el) => {
    const explicit = el.getAttribute('role');
    if (explicit) return explicit;
    const tag = el.tagName.toLowerCase();
    if (tag === 'a') return 'link';
    if (tag === 'button') return 'button';
    if (tag === 'select') return 'combobox';
    if (tag === 'textarea') return 'textbox';
    if (tag === 'input') {
      const t = (el.getAttribute('type') || 'text').toLowerCase();
      if (t === 'checkbox') return 'checkbox';
      if (t === 'radio') return 'radio';
      if (t === 'submit' || t === 'button') return 'button';
      return 'textbox';
    }
    return 'button';
  };
  const inferName = (el) => {
    const aria = el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('placeholder') || el.getAttribute('alt');
    const txt = aria || el.innerText || el.textContent || el.value || '';
    return String(txt).replace(/\\s+/g, ' ').trim().slice(0, 120);
  };

  for (const root of roots) {
    try {
      if (root.querySelector('input[type="password"]')) hasPasswordInput = true;
      for (const el of root.querySelectorAll(ROLE_SELECTOR)) {
        if (items.length >= MAX_LOCAL_REFS) break;
        if (seenEls.has(el)) continue;
        seenEls.add(el);
        if (el.tagName === 'INPUT' && (el.getAttribute('type') || '').toLowerCase() === 'hidden') continue;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        const style = window.getComputedStyle(el);
        if (style.visibility === 'hidden' || style.display === 'none') continue;
        const name = inferName(el);
        const href = el.getAttribute('href') || '';
        if (!name && !href && el.tagName !== 'INPUT' && el.tagName !== 'TEXTAREA' && el.tagName !== 'SELECT') continue;
        const idAttr = el.id ? '#' + el.id : '';
        items.push({
          role: inferRole(el),
          name: name || href || el.tagName.toLowerCase(),
          tag: el.tagName.toLowerCase(),
          href: href ? (() => { try { return new URL(href, location.href).href; } catch { return href; } })() : '',
          hint: el.tagName.toLowerCase() + idAttr,
          rect: {
            x: rect.left,
            y: rect.top,
            width: rect.width,
            height: rect.height,
            cx: rect.left + rect.width / 2,
            cy: rect.top + rect.height / 2,
          },
        });
      }
    } catch {}
  }

  return {
    title: document.title || '',
    url: location.href,
    hasPasswordInput,
    text: textChunks.join(' ').slice(0, 15000),
    items,
  };
})()`;

const WAIT_STABLE_SCRIPT = `(() => new Promise((resolve) => {
  let timer = null;
  let maxTimer = null;
  let observer = null;
  const done = () => {
    clearTimeout(timer);
    clearTimeout(maxTimer);
    try { observer?.disconnect(); } catch {}
    resolve(true);
  };
  const bump = () => {
    clearTimeout(timer);
    timer = setTimeout(done, 350);
  };
  try {
    observer = new MutationObserver(bump);
    if (document.documentElement) {
      observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true });
    }
  } catch {}
  maxTimer = setTimeout(done, 3000);
  bump();
}))()`;

function createElectronTabDriver({ webAuth, getMainWindow, getSession, uniqueDestPath, onNavChange = null }) {
  const { BrowserWindow, WebContentsView } = require('electron');

  const isViewAlive = (view) => Boolean(view && view.webContents && !view.webContents.isDestroyed());

  const attachCdp = async (win) => {
    const dbg = win.webContents.debugger;
    if (!dbg.isAttached()) dbg.attach('1.3');
    await dbg.sendCommand('Page.enable').catch(() => {});
    await dbg.sendCommand('Runtime.enable').catch(() => {});
    await dbg.sendCommand('DOM.enable').catch(() => {});
    return dbg;
  };

  const flattenFrames = (node, out = []) => {
    if (!node || out.length >= MAX_FRAMES) return out;
    out.push(node.frame);
    if (Array.isArray(node.childFrames)) {
      for (const child of node.childFrames) flattenFrames(child, out);
    }
    return out;
  };

  const evalInFrame = async (dbg, frameId, expression, awaitPromise = false) => {
    const world = await dbg.sendCommand('Page.createIsolatedWorld', {
      frameId,
      worldName: 'lumen-cdp',
      grantUniveralAccess: false,
    });
    const res = await dbg.sendCommand('Runtime.evaluate', {
      expression,
      contextId: world.executionContextId,
      returnByValue: true,
      awaitPromise,
    });
    if (res?.exceptionDetails) {
      throw new Error(res.exceptionDetails.text || 'Erro ao avaliar script no frame.');
    }
    return res?.result?.value;
  };

  const getFrameOffsets = async (dbg, frames) => {
    const offsets = new Map();
    if (!frames.length) return offsets;
    offsets.set(frames[0].id, { x: 0, y: 0 });
    for (let i = 1; i < frames.length; i += 1) {
      const f = frames[i];
      try {
        const owner = await dbg.sendCommand('DOM.getFrameOwner', { frameId: f.id });
        if (owner?.backendNodeId) {
          const box = await dbg.sendCommand('DOM.getBoxModel', { backendNodeId: owner.backendNodeId });
          const content = box?.model?.content;
          if (Array.isArray(content) && content.length >= 2) {
            const parentOff = offsets.get(f.parentId) || { x: 0, y: 0 };
            offsets.set(f.id, { x: parentOff.x + content[0], y: parentOff.y + content[1] });
            continue;
          }
        }
      } catch {}
      offsets.set(f.id, { x: 0, y: 0 });
    }
    return offsets;
  };

  const waitStopLoading = (win, timeoutMs = 10000) => new Promise((resolve) => {
    let done = false;
    const finish = () => { if (!done) { done = true; clearTimeout(timer); resolve(); } };
    const timer = setTimeout(finish, timeoutMs);
    win.webContents.once('did-stop-loading', finish);
  });

  return {
    createWindow: () => {
      const parent = getMainWindow?.();
      if (typeof WebContentsView === 'function' && parent && !parent.isDestroyed() && parent.contentView) {
        const view = new WebContentsView({
          webPreferences: {
            partition: WEB_PARTITION,
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
          },
        });
        view.setVisible?.(false);
        view.setBounds({ x: 0, y: 0, width: 0, height: 0 });
        parent.contentView.addChildView(view);
        view._lumenDocked = true;
        view._lumenParent = parent;
        view.webContents.on('did-navigate', () => {
          onNavChange?.({
            url: view.webContents.getURL(),
            title: view.webContents.getTitle(),
            canGoBack: view.webContents.canGoBack(),
          });
        });
        view.webContents.on('did-navigate-in-page', () => {
          onNavChange?.({
            url: view.webContents.getURL(),
            title: view.webContents.getTitle(),
            canGoBack: view.webContents.canGoBack(),
          });
        });
        return view;
      }
      const win = new BrowserWindow({
        show: false,
        width: 1280,
        height: 860,
        autoHideMenuBar: true,
        webPreferences: {
          partition: WEB_PARTITION,
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
        },
      });
      return win;
    },

    setDockBounds: (tab, bounds, visible) => {
      const view = tab?.win;
      if (!isViewAlive(view)) return;
      if (view._lumenDocked) {
        const b = bounds && visible && bounds.width > 0 && bounds.height > 0
          ? {
            x: Math.max(0, Math.round(bounds.x || 0)),
            y: Math.max(0, Math.round(bounds.y || 0)),
            width: Math.max(0, Math.round(bounds.width || 0)),
            height: Math.max(0, Math.round(bounds.height || 0)),
          }
          : { x: 0, y: 0, width: 0, height: 0 };
        view.setBounds(b);
        view.setVisible?.(Boolean(visible && b.width > 0 && b.height > 0));
      } else if (visible) {
        view.show?.();
      } else {
        view.hide?.();
      }
    },

    reload: (tab) => {
      if (isViewAlive(tab?.win)) tab.win.webContents.reload();
    },

    canGoBack: (tab) => (isViewAlive(tab?.win) ? Boolean(tab.win.webContents.canGoBack()) : false),

    navigate: async (tab, url) => {
      const win = tab.win;
      let status = 200;
      let lastUrl = url;
      const onNav = (_e, navUrl, code) => {
        if (navUrl) lastUrl = navUrl;
        if (code) status = code;
      };
      const onRedir = (_e, navUrl) => { if (navUrl) lastUrl = navUrl; };
      win.webContents.on('did-navigate', onNav);
      win.webContents.on('did-redirect-navigation', onRedir);
      try {
        try {
          await win.webContents.loadURL(url);
        } catch (err) {
          if (!/ERR_ABORTED|-3\b/i.test(String(err?.message || ''))) throw err;
          await waitStopLoading(win, 8000);
        }
        const dbg = await attachCdp(win);
        await evalInFrame(dbg, (await dbg.sendCommand('Page.getFrameTree')).frameTree.frame.id, WAIT_STABLE_SCRIPT, true).catch(() => {});
        return { status, finalUrl: win.webContents.getURL() || lastUrl, title: win.webContents.getTitle() || '' };
      } finally {
        win.webContents.removeListener('did-navigate', onNav);
        win.webContents.removeListener('did-redirect-navigation', onRedir);
      }
    },

    goBack: async (tab) => {
      if (tab.win.webContents.canGoBack()) {
        tab.win.webContents.goBack();
        await waitStopLoading(tab.win, 6000);
      }
    },

    waitStable: async (tab) => {
      const dbg = await attachCdp(tab.win);
      const tree = await dbg.sendCommand('Page.getFrameTree');
      const topId = tree?.frameTree?.frame?.id;
      if (topId) await evalInFrame(dbg, topId, WAIT_STABLE_SCRIPT, true).catch(() => {});
    },

    snapshot: async (tab) => {
      const dbg = await attachCdp(tab.win);
      const treeRes = await dbg.sendCommand('Page.getFrameTree');
      const frames = flattenFrames(treeRes.frameTree, []);
      const offsets = await getFrameOffsets(dbg, frames);

      const textParts = [];
      const elements = [];
      let hasPasswordInput = false;

      for (let i = 0; i < frames.length; i += 1) {
        const frame = frames[i];
        let data = null;
        try {
          data = await evalInFrame(dbg, frame.id, FRAME_EXTRACT_SCRIPT, false);
        } catch {
          continue;
        }
        if (!data) continue;
        if (data.hasPasswordInput) hasPasswordInput = true;
        if (data.text) textParts.push(i === 0 ? data.text : `[frame ${i}] ${data.text}`);
        const off = offsets.get(frame.id) || { x: 0, y: 0 };
        for (const item of data.items || []) {
          if (elements.length >= MAX_REFS) break;
          elements.push({
            ...item,
            frameIndex: i,
            frameId: frame.id,
            vx: Math.round(off.x + item.rect.cx),
            vy: Math.round(off.y + item.rect.cy),
          });
        }
      }

      return {
        url: tab.win.webContents.getURL() || tab.lastUrl || '',
        title: tab.win.webContents.getTitle() || '',
        hasPasswordInput,
        text: textParts.join('\n').slice(0, MAX_SNAPSHOT_TEXT),
        elements,
      };
    },

    dispatchClick: async (tab, { vx, vy }) => {
      const dbg = await attachCdp(tab.win);
      const x = Math.max(1, Math.round(vx));
      const y = Math.max(1, Math.round(vy));
      await dbg.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', clickCount: 0 });
      await dbg.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
      await dbg.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
    },

    dispatchType: async (tab, { vx, vy, text }) => {
      const dbg = await attachCdp(tab.win);
      if (Number.isFinite(vx) && Number.isFinite(vy)) {
        const x = Math.max(1, Math.round(vx));
        const y = Math.max(1, Math.round(vy));
        await dbg.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
        await dbg.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
      }
      await dbg.sendCommand('Input.insertText', { text: String(text || '') });
    },

    dispatchPress: async (tab, key) => {
      const dbg = await attachCdp(tab.win);
      const k = String(key || 'Enter');
      await dbg.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', key: k });
      await dbg.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', key: k });
    },

    dispatchScroll: async (tab, direction = 'down') => {
      const dbg = await attachCdp(tab.win);
      const deltaY = direction === 'up' ? -600 : 600;
      await dbg.sendCommand('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 400, y: 400, deltaX: 0, deltaY });
    },

    captureDownloadDuring: async (tab, fn, { destDirAbs, filename = '', overwrite = false, timeoutMs = 30000 }) => {
      const ses = getSession();
      return new Promise((resolve, reject) => {
        let settled = false;
        let sawDownload = false;
        let onWillDownload = null;
        const cleanup = () => {
          if (onWillDownload) ses.removeListener('will-download', onWillDownload);
        };
        const timer = setTimeout(() => {
          if (!settled) {
            settled = true;
            cleanup();
            if (!sawDownload) resolve(null);
            else reject(new Error('Tempo esgotado aguardando conclusão do download.'));
          }
        }, timeoutMs);

        onWillDownload = (_ev, item, wc) => {
          if (wc !== tab.win.webContents) return;
          sawDownload = true;
          const suggested = filename || item.getFilename() || 'material';
          const destAbs = uniqueDestPath(destDirAbs, suggested, overwrite);
          const tmpAbs = `${destAbs}.lumen-tmp`;
          const contentType = item.getMimeType?.() || 'application/octet-stream';
          item.setSavePath(tmpAbs);
          item.once('done', (_e, state) => {
            clearTimeout(timer);
            cleanup();
            if (settled) return;
            settled = true;
            if (state === 'completed') {
              try {
                fs.renameSync(tmpAbs, destAbs);
                const stat = fs.statSync(destAbs);
                resolve({ ok: true, destAbs, bytes: stat.size, contentType });
              } catch (err) {
                reject(err);
              }
            } else {
              try { fs.unlinkSync(tmpAbs); } catch {}
              reject(new Error(`Download interrompido (${state}).`));
            }
          });
        };
        ses.on('will-download', onWillDownload);

        Promise.resolve(fn()).then(() => {
          // Se nenhum download iniciou em 1.8s após o clique, segue como clique normal.
          setTimeout(() => {
            if (!sawDownload && !settled) {
              clearTimeout(timer);
              cleanup();
              settled = true;
              resolve(null);
            }
          }, 1800);
        }).catch((err) => {
          clearTimeout(timer);
          cleanup();
          if (!settled) { settled = true; reject(err); }
        });
      });
    },

    showForLogin: (tab, targetUrl, { registerResume = null } = {}) => new Promise((resolve) => {
      const win = tab.win;
      const isDocked = Boolean(win._lumenDocked);
      const parent = getMainWindow?.();
      if (!isDocked && parent && !parent.isDestroyed() && win.setParentWindow) {
        try { win.setParentWindow(parent); } catch {}
      }
      const targetOrigin = normalizeOrigin(targetUrl);
      let lastUrl = win.webContents.getURL() || targetUrl;
      let lastTitle = win.webContents.getTitle() || '';
      let visitedLogin = isAuthRequiredResponse({ url: targetUrl, finalUrl: lastUrl, title: lastTitle });
      let settled = false;

      const finish = (authenticated) => {
        if (settled) return;
        settled = true;
        registerResume?.(null);
        if (isViewAlive(win)) {
          win.webContents.removeListener('did-navigate', onNav);
          win.webContents.removeListener('did-finish-load', onLoad);
        }
        if (!isDocked && !win.isDestroyed?.()) {
          win.removeListener('close', onClose);
          try { win.setParentWindow?.(null); } catch {}
          win.hide?.();
        }
        resolve({ authenticated, finalUrl: lastUrl, title: lastTitle });
      };

      const onNav = (_e, navUrl) => {
        if (navUrl) lastUrl = navUrl;
        lastTitle = win.webContents.getTitle() || lastTitle;
        if (isAuthRequiredResponse({ url: targetUrl, finalUrl: lastUrl, title: lastTitle })) visitedLogin = true;
      };
      const onLoad = async () => {
        if (!isViewAlive(win)) return;
        lastUrl = win.webContents.getURL() || lastUrl;
        lastTitle = win.webContents.getTitle() || lastTitle;
        if (visitedLogin && targetOrigin && normalizeOrigin(lastUrl) === targetOrigin) {
          await new Promise((r) => setTimeout(r, 1200));
          if (settled || !isViewAlive(win)) return;
          const nowUrl = win.webContents.getURL() || lastUrl;
          const hasPass = await win.webContents.executeJavaScript(`Boolean(document.querySelector('input[type="password"]'))`).catch(() => false);
          if (!hasPass && !isAuthRequiredResponse({ url: targetUrl, finalUrl: nowUrl, title: win.webContents.getTitle() })) {
            finish(true);
          }
        }
      };
      const onClose = async (e) => {
        e.preventDefault();
        let hasCookies = false;
        try {
          const cookies = await getSession().cookies.get({ url: targetUrl });
          hasCookies = Array.isArray(cookies) && cookies.length > 0;
        } catch {}
        const stillLogin = isAuthRequiredResponse({ url: targetUrl, finalUrl: lastUrl, title: lastTitle });
        finish(Boolean(hasCookies || (visitedLogin && !stillLogin)));
      };

      registerResume?.(() => {
        if (isViewAlive(win)) {
          lastUrl = win.webContents.getURL() || lastUrl;
          lastTitle = win.webContents.getTitle() || lastTitle;
        }
        finish(true);
      });

      win.webContents.on('did-navigate', onNav);
      win.webContents.on('did-finish-load', onLoad);
      if (!isDocked) {
        win.on('close', onClose);
        win.setTitle('Entrar no portal — Feche esta janela após concluir o login');
        win.show();
        win.focus();
      } else {
        win.webContents.focus?.();
      }
      if (lastUrl !== targetUrl && !visitedLogin) {
        win.webContents.loadURL(targetUrl).catch(() => {});
      }
      if (authenticatedOriginCheck(lastUrl, targetOrigin, visitedLogin)) {
        webAuth?.markAuthenticated(lastUrl, lastTitle);
      }
    }),

    destroyWindow: (tab) => {
      const view = tab?.win;
      try {
        if (view?.webContents?.debugger?.isAttached?.()) {
          view.webContents.debugger.detach();
        }
      } catch {}
      try {
        if (view?._lumenDocked) {
          const parent = view._lumenParent;
          if (parent && !parent.isDestroyed() && parent.contentView) {
            try { parent.contentView.removeChildView(view); } catch {}
          }
          if (view.webContents && !view.webContents.isDestroyed()) {
            view.webContents.close?.();
          }
        } else if (view && !view.isDestroyed?.()) {
          view.destroy();
        }
      } catch {}
    },
  };
}

function authenticatedOriginCheck(url, targetOrigin, visitedLogin) {
  return Boolean(!visitedLogin && targetOrigin && normalizeOrigin(url) === targetOrigin);
}

class WebTabManager {
  constructor({ vault, webAuth = null, siteHints = null, driver = null, getMainWindow = null, getSession = null, uniqueDestPath = null, onVaultChanged = null, onDockState = null } = {}) {
    this.vault = vault;
    this.webAuth = webAuth;
    this.siteHints = siteHints;
    this.onVaultChanged = onVaultChanged || (() => {});
    this.onDockState = onDockState || (() => {});
    this.tabs = new Map();
    this.seq = 0;
    this._resumeTakeoverFn = null;
    this._dock = {
      visible: false,
      mode: 'agent',
      tabId: null,
      url: '',
      title: '',
      action: '',
      canGoBack: false,
      bounds: { x: 0, y: 0, width: 0, height: 0 },
    };
    this.driver = driver || createElectronTabDriver({
      webAuth,
      getMainWindow,
      getSession,
      uniqueDestPath,
      onNavChange: ({ url, title, canGoBack }) => {
        if (!this._dock.tabId) return;
        this.#updateDock({ url: url || this._dock.url, title: title || this._dock.title, canGoBack: Boolean(canGoBack) });
      },
    });
  }

  getDockState() {
    const { bounds, ...pub } = this._dock;
    return { ...pub, hasTab: Boolean(this._dock.tabId && this.tabs.has(this._dock.tabId)) };
  }

  #syncDriverBounds() {
    for (const [id, tab] of this.tabs.entries()) {
      const showThis = this._dock.visible && id === this._dock.tabId;
      this.driver.setDockBounds?.(tab, this._dock.bounds, showThis);
    }
  }

  #updateDock(patch = {}) {
    Object.assign(this._dock, patch);
    if (this._dock.tabId && this.tabs.has(this._dock.tabId) && patch.canGoBack === undefined && this.driver.canGoBack) {
      this._dock.canGoBack = Boolean(this.driver.canGoBack(this.tabs.get(this._dock.tabId)));
    }
    this.#syncDriverBounds();
    this.onDockState(this.getDockState());
  }

  setDockBounds(bounds = {}) {
    this._dock.bounds = {
      x: Math.max(0, Math.round(Number(bounds?.x) || 0)),
      y: Math.max(0, Math.round(Number(bounds?.y) || 0)),
      width: Math.max(0, Math.round(Number(bounds?.width) || 0)),
      height: Math.max(0, Math.round(Number(bounds?.height) || 0)),
    };
    this.#syncDriverBounds();
    return this.getDockState();
  }

  setDockVisible(visible, { mode = null } = {}) {
    const next = { visible: Boolean(visible) };
    if (mode) next.mode = mode;
    this.#updateDock(next);
    return this.getDockState();
  }

  async dockGoBack() {
    const tab = this._dock.tabId ? this.tabs.get(this._dock.tabId) : null;
    if (!tab) return { ok: false };
    await this.driver.goBack?.(tab);
    this.#updateDock({});
    return { ok: true };
  }

  dockReload() {
    const tab = this._dock.tabId ? this.tabs.get(this._dock.tabId) : null;
    if (!tab) return { ok: false };
    this.driver.reload?.(tab);
    return { ok: true };
  }

  resumeTakeover() {
    const fn = this._resumeTakeoverFn;
    this._resumeTakeoverFn = null;
    if (fn) {
      this.#updateDock({ mode: 'agent', action: 'Retomando navegação…' });
      fn();
      return { ok: true, resumed: true };
    }
    this.#updateDock({ mode: 'agent' });
    return { ok: true, resumed: false };
  }

  async #runTakeoverLogin(tab, targetUrl) {
    this.#updateDock({
      visible: true,
      mode: 'takeover',
      tabId: tab.id,
      url: tab.lastUrl || targetUrl,
      title: tab.title || '',
      action: 'Login necessário',
    });
    try {
      return await this.driver.showForLogin(tab, targetUrl, {
        registerResume: (fn) => { this._resumeTakeoverFn = fn; },
      });
    } finally {
      this._resumeTakeoverFn = null;
      this.#updateDock({ mode: 'agent', action: 'Continuando navegação…' });
    }
  }

  #getTab(tabId) {
    const tab = this.tabs.get(String(tabId || ''));
    if (!tab) throw new Error(`Aba "${tabId}" não encontrada ou já foi fechada. Use web_open para abrir uma aba.`);
    return tab;
  }

  #evictIfFull() {
    if (this.tabs.size < MAX_TABS) return;
    const oldest = [...this.tabs.values()].sort((a, b) => a.lastUsedAt - b.lastUsedAt)[0];
    if (oldest) this.close(oldest.id);
  }

  #buildSnapshot(tab, raw) {
    tab.revision += 1;
    tab.lastUrl = raw.url || tab.lastUrl;
    tab.title = raw.title || tab.title;
    tab.lastUsedAt = Date.now();
    tab.refs.clear();

    const elements = [];
    let idx = 0;
    for (const el of raw.elements || []) {
      idx += 1;
      const ref = `e${idx}`;
      tab.refs.set(ref, el);
      elements.push({
        ref,
        role: el.role,
        name: el.name,
        tag: el.tag,
        ...(el.href ? { href: el.href } : {}),
        ...(el.frameIndex ? { frame: el.frameIndex } : {}),
      });
    }

    return {
      tabId: tab.id,
      revision: tab.revision,
      url: raw.url || '',
      title: String(raw.title || '').slice(0, 300),
      text: String(raw.text || '').slice(0, MAX_SNAPSHOT_TEXT),
      elements,
    };
  }

  #resolveTarget(tab, { ref, text, selector }) {
    if (ref) {
      const hit = tab.refs.get(String(ref).trim());
      if (!hit) {
        throw new Error(`Referência "${ref}" não encontrada ou desatualizada. Rode web_snapshot para obter novas referências.`);
      }
      return hit;
    }
    const needle = String(text || selector || '').toLowerCase().trim();
    if (!needle) throw new Error('Informe `ref` ou `text` para identificar o elemento.');
    const matches = [];
    for (const el of tab.refs.values()) {
      const hay = `${el.name || ''} ${el.hint || ''} ${el.href || ''}`.toLowerCase();
      if (hay === needle) return el;
      if (hay.includes(needle)) matches.push({ el, len: hay.length });
    }
    if (matches.length) {
      matches.sort((a, b) => a.len - b.len);
      return matches[0].el;
    }
    throw new Error(`Elemento "${text || selector}" não encontrado no snapshot atual.`);
  }

  async open({ url }) {
    const targetUrl = validateHttpUrl(url);
    this.#evictIfFull();
    const id = `tab-${++this.seq}`;
    const win = this.driver.createWindow();
    const tab = {
      id,
      win,
      revision: 0,
      lastUrl: targetUrl,
      title: '',
      lastUsedAt: Date.now(),
      refs: new Map(),
    };
    this.tabs.set(id, tab);
    this.#updateDock({ tabId: id, url: targetUrl, mode: 'agent', action: 'Abrindo página…' });

    try {
      const nav = await this.driver.navigate(tab, targetUrl);
      let raw = await this.driver.snapshot(tab);
      if (isAuthRequiredResponse({
        status: nav.status,
        url: targetUrl,
        finalUrl: raw.url || nav.finalUrl,
        title: raw.title || nav.title,
        bodyText: raw.text,
        hasPasswordInput: raw.hasPasswordInput,
      })) {
        const auth = await this.#runTakeoverLogin(tab, targetUrl);
        if (!auth?.authenticated) {
          throw new Error('Autenticação necessária no portal, mas o login não foi concluído pelo usuário.');
        }
        this.webAuth?.markAuthenticated(auth.finalUrl || targetUrl, auth.title || '');
        await this.driver.waitStable?.(tab);
        raw = await this.driver.snapshot(tab);
      }
      const snap = this.#buildSnapshot(tab, raw);
      this.#updateDock({ tabId: id, url: snap.url || targetUrl, title: snap.title, action: snap.title ? `Lendo ${snap.title.slice(0, 48)}` : 'Página carregada' });
      const hintRec = this.siteHints?.get(snap.url || targetUrl);
      return hintRec ? { ...snap, siteHint: hintRec.hint } : snap;
    } catch (err) {
      this.close(id);
      throw err;
    }
  }

  async login({ url, tabId } = {}) {
    const targetUrl = validateHttpUrl(url);
    let tab = tabId ? this.tabs.get(String(tabId)) : null;
    if (!tab) {
      this.#evictIfFull();
      const id = `tab-${++this.seq}`;
      tab = {
        id,
        win: this.driver.createWindow(),
        revision: 0,
        lastUrl: targetUrl,
        title: '',
        lastUsedAt: Date.now(),
        refs: new Map(),
      };
      this.tabs.set(id, tab);
      await this.driver.navigate(tab, targetUrl).catch(() => {});
    }
    const auth = await this.#runTakeoverLogin(tab, targetUrl);
    if (!auth?.authenticated) {
      return { ok: false, authenticated: false, tabId: tab.id, message: 'Login cancelado ou não concluído pelo usuário.' };
    }
    const originInfo = this.webAuth?.markAuthenticated(auth.finalUrl || targetUrl, auth.title || '');
    return {
      ok: true,
      authenticated: true,
      tabId: tab.id,
      portal: originInfo?.origin || normalizeOrigin(targetUrl),
    };
  }

  async snapshot({ tabId }) {
    const tab = this.#getTab(tabId);
    const raw = await this.driver.snapshot(tab);
    return this.#buildSnapshot(tab, raw);
  }

  #resolveDestDir(targetDir = '') {
    if (!this.vault?.root) return null;
    const cleanDirRel = String(targetDir || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    const destDirAbs = this.vault.resolve(cleanDirRel);
    const destDirRel = this.vault.rel(destDirAbs);
    if (destDirRel && this.vault.isIgnored?.(destDirRel)) {
      throw new Error('Pasta de destino oculta ou ignorada no Lumen.');
    }
    fs.mkdirSync(destDirAbs, { recursive: true });
    return destDirAbs;
  }

  async act({ tabId, action, ref, text, selector, value, key, url, direction, ms, targetDir = '', filename = '', overwrite = false }) {
    const tab = this.#getTab(tabId);
    tab.lastUsedAt = Date.now();
    const actName = String(action || '').trim().toLowerCase();

    if (actName === 'navigate') {
      const targetUrl = validateHttpUrl(url);
      this.#updateDock({ tabId: tab.id, url: targetUrl, action: 'Navegando…' });
      const nav = await this.driver.navigate(tab, targetUrl);
      let raw = await this.driver.snapshot(tab);
      if (isAuthRequiredResponse({ status: nav.status, url: targetUrl, finalUrl: raw.url, title: raw.title, bodyText: raw.text, hasPasswordInput: raw.hasPasswordInput })) {
        const auth = await this.#runTakeoverLogin(tab, targetUrl);
        if (!auth?.authenticated) throw new Error('Autenticação necessária no portal.');
        this.webAuth?.markAuthenticated(auth.finalUrl || targetUrl, auth.title || '');
        raw = await this.driver.snapshot(tab);
      }
      const snap = this.#buildSnapshot(tab, raw);
      this.#updateDock({ tabId: tab.id, url: snap.url || targetUrl, title: snap.title, action: snap.title ? `Em ${snap.title.slice(0, 48)}` : 'Página carregada' });
      return { ok: true, action: 'navigate', snapshot: snap };
    }

    if (actName === 'back') {
      await this.driver.goBack(tab);
      const raw = await this.driver.snapshot(tab);
      return { ok: true, action: 'back', snapshot: this.#buildSnapshot(tab, raw) };
    }

    if (actName === 'scroll') {
      await this.driver.dispatchScroll(tab, direction === 'up' ? 'up' : 'down');
      await this.driver.waitStable?.(tab);
      const raw = await this.driver.snapshot(tab);
      return { ok: true, action: 'scroll', snapshot: this.#buildSnapshot(tab, raw) };
    }

    if (actName === 'press') {
      await this.driver.dispatchPress(tab, key || 'Enter');
      await this.driver.waitStable?.(tab);
      const raw = await this.driver.snapshot(tab);
      return { ok: true, action: 'press', snapshot: this.#buildSnapshot(tab, raw) };
    }

    if (actName === 'wait_for') {
      const waitMs = Math.min(Math.max(Number(ms) || 1200, 100), 10000);
      if (text) {
        const deadline = Date.now() + waitMs;
        const needle = String(text).toLowerCase();
        while (Date.now() < deadline) {
          const raw = await this.driver.snapshot(tab);
          if (String(raw.text || '').toLowerCase().includes(needle)) {
            return { ok: true, action: 'wait_for', found: true, snapshot: this.#buildSnapshot(tab, raw) };
          }
          await new Promise((r) => setTimeout(r, 350));
        }
      } else {
        await new Promise((r) => setTimeout(r, waitMs));
      }
      const raw = await this.driver.snapshot(tab);
      return { ok: true, action: 'wait_for', snapshot: this.#buildSnapshot(tab, raw) };
    }

    if (actName === 'type') {
      const target = (ref || text || selector) ? this.#resolveTarget(tab, { ref, text, selector }) : { vx: undefined, vy: undefined };
      await this.driver.dispatchType(tab, { vx: target.vx, vy: target.vy, text: value ?? text ?? '' });
      await this.driver.waitStable?.(tab);
      const raw = await this.driver.snapshot(tab);
      return { ok: true, action: 'type', snapshot: this.#buildSnapshot(tab, raw) };
    }

    if (actName === 'click') {
      const target = this.#resolveTarget(tab, { ref, text, selector });
      this.#updateDock({ tabId: tab.id, url: tab.lastUrl, action: target.name ? `Acessando ${String(target.name).slice(0, 40)}` : 'Clicando…' });
      const destDirAbs = this.vault?.root ? this.#resolveDestDir(targetDir) : null;
      let downloaded = null;
      if (destDirAbs && this.driver.captureDownloadDuring) {
        const dl = await this.driver.captureDownloadDuring(
          tab,
          () => this.driver.dispatchClick(tab, target),
          { destDirAbs, filename, overwrite, timeoutMs: 30000 },
        );
        if (dl?.ok) {
          const relPath = this.vault.rel(dl.destAbs);
          this.onVaultChanged([relPath]);
          downloaded = { path: relPath, bytes: dl.bytes, contentType: dl.contentType };
        }
      } else {
        await this.driver.dispatchClick(tab, target);
      }
      await this.driver.waitStable?.(tab);
      const raw = await this.driver.snapshot(tab);
      return {
        ok: true,
        action: 'click',
        ...(downloaded ? { downloaded } : {}),
        snapshot: this.#buildSnapshot(tab, raw),
      };
    }

    throw new Error(`Ação "${action}" não suportada. Use: click, type, press, scroll, navigate, back ou wait_for.`);
  }

  async runScript({ tabId, steps = [], repeat = null, targetDir = '', maxSteps = 25, timeoutMs = 45000 }) {
    const tab = this.#getTab(tabId);
    const topSteps = Array.isArray(steps) ? steps : [];
    const hasRepeat = Boolean(repeat && typeof repeat === 'object' && Array.isArray(repeat.steps) && repeat.steps.length);
    if (!topSteps.length && !hasRepeat) {
      throw new Error('Informe um array `steps` (e/ou `repeat.steps`) de ações declarativas para executar.');
    }

    const stepCap = Math.min(Math.max(Number(maxSteps) || 25, 1), 50);
    const timeCap = Math.min(Math.max(Number(timeoutMs) || 45000, 1000), 90000);
    const deadline = Date.now() + timeCap;
    let stepsUsed = 0;
    const collected = [];

    const checkBudget = () => {
      if (Date.now() > deadline) throw new Error('Tempo limite do web_run_script excedido.');
      stepsUsed += 1;
      if (stepsUsed > stepCap) throw new Error(`Limite de ${stepCap} passos do web_run_script excedido.`);
    };

    const runOneStep = async (step) => {
      if (!step || typeof step !== 'object') throw new Error('Cada passo em `steps` deve ser um objeto.');
      checkBudget();
      const action = String(step.action || '').trim().toLowerCase();

      if (action === 'snapshot') {
        const snap = await this.snapshot({ tabId: tab.id });
        collected.push({ step: stepsUsed, action: 'snapshot', title: snap.title, url: snap.url, text: snap.text });
        return snap;
      }
      if (action === 'sleep') {
        const ms = Math.min(Math.max(Number(step.ms) || 300, 50), 3000);
        await new Promise((r) => setTimeout(r, ms));
        return null;
      }
      if (['click', 'type', 'press', 'scroll', 'navigate', 'back', 'wait_for'].includes(action)) {
        const res = await this.act({
          ref: step.ref,
          text: step.text,
          selector: step.selector,
          value: step.value,
          key: step.key,
          url: step.url,
          direction: step.direction,
          ms: step.ms,
          filename: step.filename || '',
          overwrite: Boolean(step.overwrite),
          // Campos fixos por último para nunca serem sobrescritos.
          tabId: tab.id,
          action,
          targetDir,
        });
        if (step.collect || res.downloaded) {
          collected.push({
            step: stepsUsed,
            action,
            title: res.snapshot?.title || '',
            url: res.snapshot?.url || '',
            ...(step.collect ? { text: res.snapshot?.text || '' } : {}),
            ...(res.downloaded ? { downloaded: res.downloaded } : {}),
          });
        }
        return res.snapshot || null;
      }
      throw new Error(`Ação "${step.action}" não permitida em web_run_script. Use: snapshot, click, type, press, scroll, navigate, back, wait_for ou sleep.`);
    };

    for (const s of topSteps) {
      await runOneStep(s);
    }

    if (hasRepeat) {
      const times = Math.min(Math.max(Number(repeat.times) || 1, 1), stepCap);
      const untilText = repeat.untilText ? String(repeat.untilText).toLowerCase() : '';
      const stopWhenNoChange = Boolean(repeat.stopWhenNoChange);
      let prevSig = '';
      for (let i = 0; i < times; i += 1) {
        let lastSnap = null;
        for (const s of repeat.steps) {
          lastSnap = await runOneStep(s);
        }
        if (lastSnap) {
          if (untilText && String(lastSnap.text || '').toLowerCase().includes(untilText)) break;
          const sig = `${lastSnap.url}|${lastSnap.title}|${String(lastSnap.text || '').slice(0, 300)}`;
          if (stopWhenNoChange && prevSig && sig === prevSig) break;
          prevSig = sig;
        }
      }
    }

    let result = collected;
    const serialized = JSON.stringify(result);
    if (serialized.length > MAX_SCRIPT_RESULT_CHARS) {
      result = { truncated: true, preview: serialized.slice(0, MAX_SCRIPT_RESULT_CHARS) };
    }
    const finalSnap = await this.snapshot({ tabId: tab.id });
    return { ok: true, stepsUsed, result, snapshot: finalSnap };
  }

  close(tabId) {
    const tab = this.tabs.get(String(tabId || ''));
    if (!tab) return { ok: false };
    this.tabs.delete(tab.id);
    this.driver.destroyWindow(tab);
    if (this._dock.tabId === tab.id) {
      const fallback = [...this.tabs.values()].pop() || null;
      this.#updateDock({
        tabId: fallback?.id || null,
        url: fallback?.lastUrl || '',
        title: fallback?.title || '',
        visible: fallback ? this._dock.visible : false,
        mode: 'agent',
        action: '',
      });
    }
    return { ok: true, tabId: tab.id };
  }

  dispose() {
    for (const id of [...this.tabs.keys()]) {
      this.close(id);
    }
  }
}

module.exports = {
  WebTabManager,
  WEB_PARTITION,
  validateHttpUrl,
};
