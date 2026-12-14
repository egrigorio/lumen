// Scrape e download autenticados de portais web (ex.: Cisco NetAcad) direto para a pasta do espaço ativo no Lumen.
// Usa uma sessão persistente isolada (`persist:lumen-web`) para suportar formulários, SSO e 2FA sem expor segredos ao chat.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { normalizeOrigin, isAuthRequiredResponse } = require('./web-auth');

const WEB_PARTITION = 'persist:lumen-web';
const MAX_TEXT_CHARS = 25000;
const MAX_LINKS = 150;
const MAX_DOWNLOAD_BYTES = 200 * 1024 * 1024;

const WEB_TOOLS = [
  {
    name: 'web_open',
    description: 'Opens or navigates a persistent live tab (with CDP, Shadow DOM, iframes, and automatic SSO/2FA support) and returns `tabId` + initial snapshot with element refs (`e1`, `e2`...).',
    inputSchema: {
      type: 'object',
      required: ['url'],
      properties: {
        url: { type: 'string', description: 'Full URL (http:// or https://) of the page or portal.' },
      },
    },
  },
  {
    name: 'web_snapshot',
    description: 'Reads the current snapshot of a live tab (`tabId`), traversing Shadow DOM and iframes, returning visible text and actionable elements with `ref` (`e1`, `e2`...).',
    inputSchema: {
      type: 'object',
      required: ['tabId'],
      properties: {
        tabId: { type: 'string', description: 'Tab ID returned by web_open.' },
      },
    },
  },
  {
    name: 'web_act',
    description: 'Executes a real CDP action on the live tab (`click`, `type`, `press`, `scroll`, `navigate`, `back`, `wait_for`). If a click triggers a download, it automatically captures and saves it to `targetDir` in the active space.',
    inputSchema: {
      type: 'object',
      required: ['tabId', 'action'],
      properties: {
        tabId: { type: 'string', description: 'Live tab ID.' },
        action: { type: 'string', enum: ['click', 'type', 'press', 'scroll', 'navigate', 'back', 'wait_for'], description: 'Action to execute.' },
        ref: { type: 'string', description: 'Element reference (e.g., "e12") obtained from web_open/web_snapshot.' },
        text: { type: 'string', description: 'Element text (alternative to `ref`) or text for `wait_for`.' },
        selector: { type: 'string', description: 'Selector/id hint (alternative to `ref`).' },
        value: { type: 'string', description: 'Text to type when `action` is `type`.' },
        key: { type: 'string', description: 'Key for `press` (e.g., "Enter", "Escape").' },
        url: { type: 'string', description: 'Destination URL when `action` is `navigate`.' },
        direction: { type: 'string', enum: ['down', 'up'], description: 'Direction for `scroll`.' },
        ms: { type: 'number', description: 'Time in ms for `wait_for`.' },
        targetDir: { type: 'string', description: 'Relative folder in the active space to save into if the click triggers a download.' },
        filename: { type: 'string', description: 'Optional filename if the click triggers a download.' },
        overwrite: { type: 'boolean', description: 'Overwrite existing file on download.' },
      },
    },
  },
  {
    name: 'web_run_script',
    description: 'Runs a declarative JSON sequence of actions on the live tab (`tabId`) in a single call (no eval/arbitrary JS). Accepts `steps` and/or `repeat` (`{ times, untilText?, stopWhenNoChange?, steps }`) with actions `snapshot`, `click`, `type`, `press`, `scroll`, `navigate`, `back`, `wait_for`, and `sleep` (use `collect: true` on a step or `action: "snapshot"` to collect text from each section).',
    inputSchema: {
      type: 'object',
      required: ['tabId'],
      properties: {
        tabId: { type: 'string', description: 'Live tab ID.' },
        steps: {
          type: 'array',
          items: { type: 'object' },
          description: 'List of declarative steps, e.g.: [{ "action": "snapshot" }, { "action": "click", "text": "Next" }].',
        },
        repeat: {
          type: 'object',
          description: 'Optional declarative loop: { "times": 10, "stopWhenNoChange": true, "untilText": "End", "steps": [{ "action": "snapshot" }, { "action": "click", "text": "Next" }] }.',
        },
        targetDir: { type: 'string', description: 'Relative folder in the active space if clicks trigger downloads.' },
        maxSteps: { type: 'number', description: 'Total step limit (default 25, max 50).' },
        timeoutMs: { type: 'number', description: 'Total timeout in ms (default 45000, max 90000).' },
      },
    },
  },
  {
    name: 'web_close',
    description: 'Closes a live tab (`tabId`) when finished.',
    inputSchema: {
      type: 'object',
      required: ['tabId'],
      properties: {
        tabId: { type: 'string', description: 'Live tab ID to close.' },
      },
    },
  },
  {
    name: 'web_browse',
    description: 'One-shot shortcut to open a URL and extract text/links/buttons (for interactive flows in SPAs/iframes, prefer web_open + web_snapshot + web_act/web_run_script).',
    inputSchema: {
      type: 'object',
      required: ['url'],
      properties: {
        url: { type: 'string', description: 'Full URL (http:// or https://) of the page or portal.' },
        clickText: { type: 'string', description: 'Optional: exact or partial text of a button/card/tab to click after opening the page.' },
        clickSteps: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional: sequence of button/subsection texts to click in order.',
        },
        collectSteps: { type: 'boolean', description: 'If true with clickSteps, collects text and links from each step into `sections`.' },
        scrollToBottom: { type: 'boolean', description: 'If true, scrolls the page to the bottom.' },
        waitMs: { type: 'number', description: 'Optional: extra wait time in ms.' },
      },
    },
  },
  {
    name: 'web_download',
    description: 'Downloads a file or material (PDF, PPTX, DOCX, ZIP, PKT, etc.) from an authenticated URL or via JS click (`tabId` or `pageUrl` + `clickText`), saving directly into the active Lumen space folder.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'URL of the file to download (required unless tabId/pageUrl + clickText is provided).' },
        tabId: { type: 'string', description: 'Optional: ID of an already-open, logged-in live tab to trigger the download.' },
        pageUrl: { type: 'string', description: 'Optional: URL of the page containing the JS button/link that triggers the download.' },
        clickText: { type: 'string', description: 'Optional: text of the button/item that triggers the download via JavaScript.' },
        targetDir: { type: 'string', description: 'Relative folder inside the active space (e.g., "Internet Networks"). Created automatically if missing.' },
        filename: { type: 'string', description: 'Desired filename (optional).' },
        overwrite: { type: 'boolean', description: 'If true, replaces an existing file with the same name.' },
      },
    },
  },
  {
    name: 'web_login',
    description: 'Opens Lumen\'s secure login window (persistent session with SSO and 2FA support, reusing the same live tab if `tabId` is provided).',
    inputSchema: {
      type: 'object',
      required: ['url'],
      properties: {
        url: { type: 'string', description: 'Portal URL where the user should sign in.' },
        tabId: { type: 'string', description: 'Optional: existing live tab to show to the user.' },
      },
    },
  },
  {
    name: 'lumen_write_note',
    description: 'Creates or updates a Markdown note (.md or .markdown) inside the active Lumen space/course folder (creating subfolders if needed).',
    inputSchema: {
      type: 'object',
      required: ['path', 'content'],
      properties: {
        path: { type: 'string', description: 'Relative path in the active space ending in .md or .markdown (e.g., "Internet Networks/Module-1.md").' },
        content: { type: 'string', description: 'Complete Markdown content of the note.' },
        append: { type: 'boolean', description: 'If true, appends to the end of the existing note instead of replacing it.' },
      },
    },
  },
  {
    name: 'web_save_site_hint',
    description: 'Saves a short navigation/structure hint for a domain (e.g., path to modules, iframe presence, download button) to save tokens on future visits. Never save passwords, tokens, or credentials.',
    inputSchema: {
      type: 'object',
      required: ['hint'],
      properties: {
        url: { type: 'string', description: 'Portal URL (e.g., https://netacad.com/...).' },
        domain: { type: 'string', description: 'Portal domain (alternative to URL, e.g., netacad.com).' },
        hint: { type: 'string', description: 'Concise navigation/structure hint (max 800 characters, no secrets).' },
      },
    },
  },
];

function validateHttpUrl(rawUrl) {
  let u;
  try {
    u = new URL(String(rawUrl || '').trim());
  } catch {
    throw new Error('Invalid URL. Please provide an address starting with http:// or https://.');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new Error(`Protocol not allowed (${u.protocol}). Only http:// and https:// are accepted.`);
  }
  return u.toString();
}

function classifyLink(href, text = '') {
  const clean = String(href || '').split('#')[0].split('?')[0].toLowerCase();
  const ext = path.extname(clean).replace(/^\./, '');
  if (['pdf', 'pptx', 'ppt', 'docx', 'doc', 'xlsx', 'zip', 'md', 'txt', 'ipynb', 'csv'].includes(ext)) return ext;
  if (/pdf/i.test(text)) return 'pdf';
  return 'page';
}

function stripHtmlToText(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<\/(p|div|li|h[1-6]|tr|br|section|article)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function extractHtmlLinks(html, baseUrl) {
  const out = [];
  const seen = new Set();
  const re = /<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(html)) !== null && out.length < MAX_LINKS) {
    const rawHref = (m[1] || m[2] || m[3] || '').trim();
    if (!rawHref || rawHref.startsWith('#') || /^(javascript|mailto|tel):/i.test(rawHref)) continue;
    let abs;
    try { abs = new URL(rawHref, baseUrl).toString(); } catch { continue; }
    if (!/^https?:\/\//i.test(abs) || seen.has(abs)) continue;
    seen.add(abs);
    const label = stripHtmlToText(m[4]).replace(/\s+/g, ' ').trim().slice(0, 140);
    out.push({ text: label || path.basename(new URL(abs).pathname) || abs, url: abs, kind: classifyLink(abs, label) });
  }
  return out;
}

function sanitizeFilename(name, fallback = 'material') {
  const base = path.basename(String(name || '').trim())
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/^\.+/, '')
    .trim();
  return base || fallback;
}

function parseContentDispositionFilename(header) {
  if (!header) return null;
  const utf8 = header.match(/filename\*\s*=\s*UTF-8''([^;\r\n]+)/i);
  if (utf8) {
    try { return decodeURIComponent(utf8[1].trim().replace(/^["']|["']$/g, '')); } catch {}
  }
  const plain = header.match(/filename\s*=\s*(?:"([^"]+)"|'([^']+)'|([^;\r\n]+))/i);
  if (plain) return (plain[1] || plain[2] || plain[3] || '').trim();
  return null;
}

function extFromContentType(ct = '') {
  const mime = String(ct).split(';')[0].trim().toLowerCase();
  const map = {
    'application/pdf': '.pdf',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation': '.pptx',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
    'application/zip': '.zip',
    'text/markdown': '.md',
    'text/plain': '.txt',
    'text/html': '.html',
    'application/json': '.json',
    'image/png': '.png',
    'image/jpeg': '.jpg',
  };
  return map[mime] || '';
}

function uniqueDestPath(dir, rawFilename, overwrite = false) {
  const safe = sanitizeFilename(rawFilename, 'material');
  const first = path.join(dir, safe);
  if (overwrite || !fs.existsSync(first)) return first;
  const ext = path.extname(safe);
  const stem = ext ? safe.slice(0, -ext.length) : safe;
  for (let i = 2; i < 1000; i += 1) {
    const candidate = path.join(dir, `${stem}-${i}${ext}`);
    if (!fs.existsSync(candidate)) return candidate;
  }
  return path.join(dir, `${stem}-${Date.now()}${ext}`);
}

class WebScraper {
  constructor({
    vault,
    webAuth = null,
    webTabs = null,
    siteHints = null,
    getSession = null,
    fetchFn = null,
    loadPageFn = null,
    openLoginWindowFn = null,
    downloadViaBrowserFn = null,
    onVaultChanged = null,
  } = {}) {
    this.vault = vault;
    this.webAuth = webAuth;
    this.webTabs = webTabs;
    this.siteHints = siteHints;
    this.getSession = getSession;
    this.fetchFn = fetchFn;
    this.loadPageFn = loadPageFn;
    this.openLoginWindowFn = openLoginWindowFn;
    this.downloadViaBrowserFn = downloadViaBrowserFn;
    this.onVaultChanged = onVaultChanged || (() => {});
  }

  saveSiteHint({ url = '', domain = '', hint = '' } = {}) {
    if (!this.siteHints) throw new Error('Site Hints storage is unavailable.');
    const rec = this.siteHints.save(domain || url, hint);
    return { ok: true, ...rec };
  }

  #resolveFetch() {
    if (this.fetchFn) return this.fetchFn;
    const ses = this.getSession?.();
    if (ses && typeof ses.fetch === 'function') return (url, init) => ses.fetch(url, init);
    return (url, init) => fetch(url, init);
  }

  async #fetchWithSession(url, init = {}) {
    const doFetch = this.#resolveFetch();
    return doFetch(url, { redirect: 'follow', ...init });
  }

  async #defaultLoadPage(url) {
    const res = await this.#fetchWithSession(url);
    const contentType = res.headers?.get?.('content-type') || '';
    const finalUrl = res.url || url;
    if (!/html|xhtml|xml|text/i.test(contentType)) {
      return {
        status: res.status,
        url,
        finalUrl,
        title: path.basename(new URL(finalUrl).pathname) || finalUrl,
        text: `Binary file (${contentType || 'unknown'}). Use web_download to save it to the study folder.`,
        links: [{ text: 'Download file', url: finalUrl, kind: classifyLink(finalUrl) }],
        hasPasswordInput: false,
      };
    }
    const html = await res.text();
    const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const title = titleMatch ? stripHtmlToText(titleMatch[1]) : finalUrl;
    const hasPasswordInput = /<input[^>]+type\s*=\s*["']?password["']?/i.test(html);
    return {
      status: res.status,
      url,
      finalUrl,
      title,
      text: stripHtmlToText(html).slice(0, MAX_TEXT_CHARS),
      links: extractHtmlLinks(html, finalUrl),
      hasPasswordInput,
    };
  }

  async #loadPage(url, opts = {}) {
    if (this.loadPageFn) return this.loadPageFn(url, opts);
    return this.#defaultLoadPage(url);
  }

  async login({ url, tabId } = {}) {
    if (this.webTabs) return this.webTabs.login({ url, tabId });
    const targetUrl = validateHttpUrl(url);
    if (!this.openLoginWindowFn) {
      throw new Error('Interactive login window is unavailable in this environment.');
    }
    const res = await this.openLoginWindowFn(targetUrl);
    if (!res?.authenticated) {
      return { ok: false, authenticated: false, message: 'Login canceled or not completed by the user.' };
    }
    const originInfo = this.webAuth?.markAuthenticated(res.finalUrl || targetUrl, res.title || '');
    return {
      ok: true,
      authenticated: true,
      portal: originInfo?.origin || normalizeOrigin(targetUrl),
    };
  }

  openTab(opts) {
    if (!this.webTabs) throw new Error('Live tab manager is unavailable.');
    return this.webTabs.open(opts);
  }

  snapshotTab(opts) {
    if (!this.webTabs) throw new Error('Live tab manager is unavailable.');
    return this.webTabs.snapshot(opts);
  }

  actTab(opts) {
    if (!this.webTabs) throw new Error('Live tab manager is unavailable.');
    return this.webTabs.act(opts);
  }

  runScriptTab(opts) {
    if (!this.webTabs) throw new Error('Live tab manager is unavailable.');
    return this.webTabs.runScript(opts);
  }

  closeTab(opts) {
    if (!this.webTabs) throw new Error('Live tab manager is unavailable.');
    return this.webTabs.close(opts?.tabId);
  }

  async browse({ url, clickText = '', clickSteps = [], collectSteps = false, scrollToBottom = false, waitMs = 0 }) {
    const targetUrl = validateHttpUrl(url);
    const steps = Array.isArray(clickSteps) ? clickSteps.map((s) => String(s || '').trim()).filter(Boolean).slice(0, 20) : [];
    const loadOpts = {
      clickText: String(clickText || '').trim(),
      clickSteps: steps,
      collectSteps: Boolean(collectSteps),
      scrollToBottom: Boolean(scrollToBottom),
      waitMs: Number(waitMs) || 0,
    };
    let page;
    try {
      page = await this.#loadPage(targetUrl, loadOpts);
    } catch (err) {
      if (/ERR_ABORTED|-3\b/i.test(String(err?.message || ''))) {
        page = { status: 401, url: targetUrl, finalUrl: err.url || targetUrl, title: '', text: '', links: [], buttons: [], hasPasswordInput: true };
      } else {
        throw err;
      }
    }

    if (isAuthRequiredResponse({
      status: page.status,
      url: targetUrl,
      finalUrl: page.finalUrl,
      title: page.title,
      bodyText: page.text,
      hasPasswordInput: page.hasPasswordInput,
    })) {
      if (!this.openLoginWindowFn) {
        throw new Error('This portal requires authentication and the login window could not be opened.');
      }
      const auth = await this.openLoginWindowFn(targetUrl);
      if (!auth?.authenticated) {
        throw new Error('Portal authentication is required, but login was not completed by the user.');
      }
      this.webAuth?.markAuthenticated(auth.finalUrl || targetUrl, auth.title || '');
      page = await this.#loadPage(targetUrl, loadOpts);
      if (isAuthRequiredResponse({
        status: page.status,
        url: targetUrl,
        finalUrl: page.finalUrl,
        title: page.title,
        bodyText: page.text,
        hasPasswordInput: page.hasPasswordInput,
      })) {
        throw new Error('The portal still required authentication after login. Check whether your account has access to the material.');
      }
    }

    const out = {
      url: targetUrl,
      finalUrl: page.finalUrl || targetUrl,
      title: String(page.title || '').slice(0, 300),
      text: String(page.text || '').slice(0, MAX_TEXT_CHARS),
      links: Array.isArray(page.links) ? page.links.slice(0, MAX_LINKS) : [],
      buttons: Array.isArray(page.buttons) ? page.buttons.slice(0, 60) : [],
    };
    if (Array.isArray(page.sections) && page.sections.length) {
      out.sections = page.sections;
    }
    const hintRec = this.siteHints?.get(out.url || targetUrl);
    if (hintRec) out.siteHint = hintRec.hint;
    return out;
  }

  async writeNote({ path: relPath, content, append = false }) {
    if (!this.vault?.root) {
      throw new Error('No active space or study folder in Lumen. Open a space before saving notes.');
    }
    const cleanRel = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
    if (!cleanRel) throw new Error('Please specify the note path (e.g., "Networks/Module-1.md").');
    if (!/\.(md|markdown)$/i.test(cleanRel)) {
      throw new Error('Only Markdown files (.md or .markdown) can be created with lumen_write_note.');
    }
    const destAbs = this.vault.resolve(cleanRel);
    const normRel = this.vault.rel(destAbs);
    if (this.vault.isIgnored?.(normRel)) {
      throw new Error('Path is hidden or ignored in Lumen.');
    }
    await fsp.mkdir(path.dirname(destAbs), { recursive: true });
    let nextText = String(content ?? '');
    if (append && fs.existsSync(destAbs)) {
      const prev = await fsp.readFile(destAbs, 'utf8');
      nextText = prev + (prev.endsWith('\n') || !prev ? '' : '\n\n') + nextText;
    }
    const tmpAbs = `${destAbs}.lumen-tmp`;
    await fsp.writeFile(tmpAbs, nextText, 'utf8');
    await fsp.rename(tmpAbs, destAbs);
    this.onVaultChanged([normRel]);
    return {
      ok: true,
      path: normRel,
      bytes: Buffer.byteLength(nextText, 'utf8'),
    };
  }

  async download({ url = '', tabId = '', pageUrl = '', clickText = '', targetDir = '', filename = '', overwrite = false }) {
    const cleanClick = String(clickText || '').trim();
    if (tabId && cleanClick && this.webTabs) {
      const res = await this.webTabs.act({ tabId, action: 'click', text: cleanClick, targetDir, filename, overwrite });
      if (res?.downloaded) return { ok: true, ...res.downloaded };
      throw new Error(`Clicking "${cleanClick}" in tab ${tabId} did not start a download.`);
    }
    const targetUrl = url ? validateHttpUrl(url) : (pageUrl ? validateHttpUrl(pageUrl) : '');
    if (!targetUrl) {
      throw new Error('Provide `url` or `pageUrl` + `clickText` to download the material.');
    }
    const cleanPageUrl = pageUrl ? validateHttpUrl(pageUrl) : '';
    if (!this.vault?.root) {
      throw new Error('No active space or study folder in Lumen. Open a space before downloading materials.');
    }

    const cleanDirRel = String(targetDir || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    const destDirAbs = this.vault.resolve(cleanDirRel);
    const destDirRel = this.vault.rel(destDirAbs);
    if (destDirRel && this.vault.isIgnored?.(destDirRel)) {
      throw new Error('Destination folder is hidden or ignored in Lumen.');
    }
    await fsp.mkdir(destDirAbs, { recursive: true });

    const tryBrowserDownload = async () => {
      if (!this.downloadViaBrowserFn) return null;
      const dl = await this.downloadViaBrowserFn({
        url: url ? targetUrl : '',
        pageUrl: cleanPageUrl || targetUrl,
        clickText: cleanClick,
        destDirAbs,
        filename: String(filename || '').trim(),
        overwrite: Boolean(overwrite),
      });
      if (dl?.needsAuth) {
        if (!this.openLoginWindowFn) {
          throw new Error('This download requires authentication and the login window could not be opened.');
        }
        const auth = await this.openLoginWindowFn(cleanPageUrl || targetUrl);
        if (!auth?.authenticated) {
          throw new Error('Download canceled: portal authentication was not completed.');
        }
        this.webAuth?.markAuthenticated(auth.finalUrl || cleanPageUrl || targetUrl, auth.title || '');
        const retryDl = await this.downloadViaBrowserFn({
          url: url ? targetUrl : '',
          pageUrl: cleanPageUrl || targetUrl,
          clickText: cleanClick,
          destDirAbs,
          filename: String(filename || '').trim(),
          overwrite: Boolean(overwrite),
        });
        if (!retryDl?.ok) {
          throw new Error(retryDl?.error || 'Could not download the material after login.');
        }
        return retryDl;
      }
      if (!dl?.ok) {
        throw new Error(dl?.error || 'Could not complete the download via the browser session.');
      }
      return dl;
    };

    if (cleanClick) {
      const dl = await tryBrowserDownload();
      const relPath = this.vault.rel(dl.destAbs);
      this.onVaultChanged([relPath]);
      return {
        ok: true,
        path: relPath,
        bytes: dl.bytes,
        contentType: dl.contentType || 'application/octet-stream',
      };
    }

    const fetchOnce = async () => {
      const res = await this.#fetchWithSession(targetUrl);
      const contentType = res.headers?.get?.('content-type') || '';
      const finalUrl = res.url || targetUrl;
      if (res.status === 401 || res.status === 403) {
        return { needsAuth: true, res, contentType, finalUrl };
      }
      const wantsHtml = /\.html?$/i.test(filename || new URL(finalUrl).pathname);
      if (/text\/html/i.test(contentType) && !wantsHtml) {
        const preview = await res.clone?.().text?.().catch(() => res.text()) || '';
        const hasPasswordInput = /<input[^>]+type\s*=\s*["']?password["']?/i.test(preview);
        if (isAuthRequiredResponse({ status: res.status, url: targetUrl, finalUrl, bodyText: preview, hasPasswordInput })) {
          return { needsAuth: true, res, contentType, finalUrl };
        }
        return { needsAuth: false, res, contentType, finalUrl, preloadedText: preview };
      }
      return { needsAuth: false, res, contentType, finalUrl };
    };

    let attempt = await fetchOnce();
    if (attempt.needsAuth || !attempt.res.ok) {
      if (this.downloadViaBrowserFn) {
        const dl = await tryBrowserDownload();
        const relPath = this.vault.rel(dl.destAbs);
        this.onVaultChanged([relPath]);
        return {
          ok: true,
          path: relPath,
          bytes: dl.bytes,
          contentType: dl.contentType || 'application/octet-stream',
        };
      }
      if (attempt.needsAuth) {
        if (!this.openLoginWindowFn) {
          throw new Error('This download requires authentication and the login window could not be opened.');
        }
        const auth = await this.openLoginWindowFn(targetUrl);
        if (!auth?.authenticated) {
          throw new Error('Download canceled: portal authentication was not completed.');
        }
        this.webAuth?.markAuthenticated(auth.finalUrl || targetUrl, auth.title || '');
        attempt = await fetchOnce();
        if (attempt.needsAuth) {
          throw new Error('The portal refused the download even after login (no permission or session expired).');
        }
      }
    }

    const { res, contentType, finalUrl, preloadedText } = attempt;
    if (!res.ok) {
      throw new Error(`Failed to download file (HTTP ${res.status}).`);
    }

    const dispName = parseContentDispositionFilename(res.headers?.get?.('content-disposition'));
    let urlName = '';
    try { urlName = decodeURIComponent(path.basename(new URL(finalUrl).pathname)); } catch {}
    let chosenName = sanitizeFilename(filename || dispName || urlName || 'material', 'material');
    if (!path.extname(chosenName)) {
      chosenName += extFromContentType(contentType);
    }

    const buf = preloadedText !== undefined
      ? Buffer.from(preloadedText, 'utf8')
      : Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_DOWNLOAD_BYTES) {
      throw new Error(`File exceeds the ${Math.round(MAX_DOWNLOAD_BYTES / (1024 * 1024))} MB limit.`);
    }

    const destAbs = uniqueDestPath(destDirAbs, chosenName, Boolean(overwrite));
    const destRel = this.vault.rel(destAbs);
    if (this.vault.isIgnored?.(destRel)) {
      throw new Error('Filename not allowed in the study folder.');
    }

    const tmpAbs = `${destAbs}.lumen-tmp`;
    await fsp.writeFile(tmpAbs, buf);
    await fsp.rename(tmpAbs, destAbs);
    this.onVaultChanged([destRel]);

    return {
      ok: true,
      path: destRel,
      bytes: buf.length,
      contentType: contentType.split(';')[0].trim() || 'application/octet-stream',
    };
  }
}

module.exports = {
  WebScraper,
  WEB_TOOLS,
  WEB_PARTITION,
  validateHttpUrl,
  sanitizeFilename,
  uniqueDestPath,
  parseContentDispositionFilename,
  extractHtmlLinks,
  stripHtmlToText,
};
