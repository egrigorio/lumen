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
    name: 'web_browse',
    description: 'Abre uma URL (http/https) usando a sessão autenticada do Lumen (suporta SPAs e Shadow DOM) e retorna o título, texto da página, links e botões/cartões clicáveis. Se o site exigir login (SSO/Keycloak/2FA), abre automaticamente a janela segura de login. Use `clickText` para clicar em um curso, módulo ou botão sem href.',
    inputSchema: {
      type: 'object',
      required: ['url'],
      properties: {
        url: { type: 'string', description: 'URL completa (http:// ou https://) da página ou portal.' },
        clickText: { type: 'string', description: 'Opcional: texto exato ou parcial de um botão/cartão/aba para clicar após abrir a página (ex.: "Internet Networks", "Course Resources").' },
        waitMs: { type: 'number', description: 'Opcional: tempo extra em ms para aguardar carregamento dinâmico (padrão automático).' },
      },
    },
  },
  {
    name: 'web_download',
    description: 'Baixa um arquivo ou material (PDF, PPTX, DOCX, ZIP, HTML, etc.) de uma URL autenticada diretamente para uma pasta do espaço ativo no Lumen.',
    inputSchema: {
      type: 'object',
      required: ['url'],
      properties: {
        url: { type: 'string', description: 'URL completa (http:// ou https://) do arquivo para baixar.' },
        targetDir: { type: 'string', description: 'Pasta relativa dentro do espaço ativo (ex.: "Redes/NetAcad"). Se omitida, salva na raiz do espaço.' },
        filename: { type: 'string', description: 'Nome de arquivo desejado (opcional; se omitido, usa o nome do servidor/URL).' },
        overwrite: { type: 'boolean', description: 'Se verdadeiro, substitui arquivo existente com o mesmo nome.' },
      },
    },
  },
  {
    name: 'web_login',
    description: 'Abre a janela segura de login do Lumen (sessão persistente com suporte a SSO e 2FA) para o usuário entrar em um portal antes de buscar ou baixar materiais.',
    inputSchema: {
      type: 'object',
      required: ['url'],
      properties: {
        url: { type: 'string', description: 'URL do portal onde o usuário deve fazer login.' },
      },
    },
  },
];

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
    getSession = null,
    fetchFn = null,
    loadPageFn = null,
    openLoginWindowFn = null,
    onVaultChanged = null,
  } = {}) {
    this.vault = vault;
    this.webAuth = webAuth;
    this.getSession = getSession;
    this.fetchFn = fetchFn;
    this.loadPageFn = loadPageFn;
    this.openLoginWindowFn = openLoginWindowFn;
    this.onVaultChanged = onVaultChanged || (() => {});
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
        text: `Arquivo binário (${contentType || 'desconhecido'}). Use web_download para baixar para a pasta de estudo.`,
        links: [{ text: 'Baixar arquivo', url: finalUrl, kind: classifyLink(finalUrl) }],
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

  async login({ url }) {
    const targetUrl = validateHttpUrl(url);
    if (!this.openLoginWindowFn) {
      throw new Error('Janela de login interativa indisponível neste ambiente.');
    }
    const res = await this.openLoginWindowFn(targetUrl);
    if (!res?.authenticated) {
      return { ok: false, authenticated: false, message: 'Login cancelado ou não concluído pelo usuário.' };
    }
    const originInfo = this.webAuth?.markAuthenticated(res.finalUrl || targetUrl, res.title || '');
    return {
      ok: true,
      authenticated: true,
      portal: originInfo?.origin || normalizeOrigin(targetUrl),
    };
  }

  async browse({ url, clickText = '', waitMs = 0 }) {
    const targetUrl = validateHttpUrl(url);
    const loadOpts = { clickText: String(clickText || '').trim(), waitMs: Number(waitMs) || 0 };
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
        throw new Error('Este portal exige autenticação e não foi possível abrir a janela de login.');
      }
      const auth = await this.openLoginWindowFn(targetUrl);
      if (!auth?.authenticated) {
        throw new Error('Autenticação necessária no portal, mas o login não foi concluído pelo usuário.');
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
        throw new Error('O portal continuou exigindo autenticação após o login. Verifique se a conta tem acesso ao material.');
      }
    }

    return {
      url: targetUrl,
      finalUrl: page.finalUrl || targetUrl,
      title: String(page.title || '').slice(0, 300),
      text: String(page.text || '').slice(0, MAX_TEXT_CHARS),
      links: Array.isArray(page.links) ? page.links.slice(0, MAX_LINKS) : [],
      buttons: Array.isArray(page.buttons) ? page.buttons.slice(0, 60) : [],
    };
  }

  async download({ url, targetDir = '', filename = '', overwrite = false }) {
    const targetUrl = validateHttpUrl(url);
    if (!this.vault?.root) {
      throw new Error('Nenhum espaço ou pasta de estudo ativo no Lumen. Abra um espaço antes de baixar materiais.');
    }

    const cleanDirRel = String(targetDir || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    const destDirAbs = this.vault.resolve(cleanDirRel);
    const destDirRel = this.vault.rel(destDirAbs);
    if (destDirRel && this.vault.isIgnored?.(destDirRel)) {
      throw new Error('Pasta de destino oculta ou ignorada no Lumen.');
    }
    await fsp.mkdir(destDirAbs, { recursive: true });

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
    if (attempt.needsAuth) {
      if (!this.openLoginWindowFn) {
        throw new Error('Este download exige autenticação e não foi possível abrir a janela de login.');
      }
      const auth = await this.openLoginWindowFn(targetUrl);
      if (!auth?.authenticated) {
        throw new Error('Download cancelado: autenticação no portal não foi concluída.');
      }
      this.webAuth?.markAuthenticated(auth.finalUrl || targetUrl, auth.title || '');
      attempt = await fetchOnce();
      if (attempt.needsAuth) {
        throw new Error('O portal recusou o download mesmo após o login (sem permissão ou sessão expirada).');
      }
    }

    const { res, contentType, finalUrl, preloadedText } = attempt;
    if (!res.ok) {
      throw new Error(`Falha ao baixar arquivo (HTTP ${res.status}).`);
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
      throw new Error(`Arquivo excede o limite de ${Math.round(MAX_DOWNLOAD_BYTES / (1024 * 1024))} MB.`);
    }

    const destAbs = uniqueDestPath(destDirAbs, chosenName, Boolean(overwrite));
    const destRel = this.vault.rel(destAbs);
    if (this.vault.isIgnored?.(destRel)) {
      throw new Error('Nome de arquivo não permitido na pasta de estudo.');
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
  parseContentDispositionFilename,
  extractHtmlLinks,
  stripHtmlToText,
};
