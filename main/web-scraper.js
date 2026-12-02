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
    description: 'Abre ou navega uma aba viva persistente (com CDP, suporte a Shadow DOM, iframes e SSO/2FA automático) e retorna `tabId` + snapshot inicial com referências (`e1`, `e2`...).',
    inputSchema: {
      type: 'object',
      required: ['url'],
      properties: {
        url: { type: 'string', description: 'URL completa (http:// ou https://) da página ou portal.' },
      },
    },
  },
  {
    name: 'web_snapshot',
    description: 'Lê o snapshot atual de uma aba viva (`tabId`), atravessando Shadow DOM e iframes, retornando texto visível e elementos acionáveis com `ref` (`e1`, `e2`...).',
    inputSchema: {
      type: 'object',
      required: ['tabId'],
      properties: {
        tabId: { type: 'string', description: 'ID da aba retornado por web_open.' },
      },
    },
  },
  {
    name: 'web_act',
    description: 'Executa uma ação real via CDP na aba viva (`click`, `type`, `press`, `scroll`, `navigate`, `back`, `wait_for`). Se um clique iniciar um download, captura e salva automaticamente em `targetDir` no espaço ativo.',
    inputSchema: {
      type: 'object',
      required: ['tabId', 'action'],
      properties: {
        tabId: { type: 'string', description: 'ID da aba viva.' },
        action: { type: 'string', enum: ['click', 'type', 'press', 'scroll', 'navigate', 'back', 'wait_for'], description: 'Ação a executar.' },
        ref: { type: 'string', description: 'Referência do elemento (ex.: "e12") obtida em web_open/web_snapshot.' },
        text: { type: 'string', description: 'Texto do elemento (alternativa ao `ref`) ou texto para `wait_for`.' },
        selector: { type: 'string', description: 'Dica de seletor/id (alternativa ao `ref`).' },
        value: { type: 'string', description: 'Texto a digitar quando `action` for `type`.' },
        key: { type: 'string', description: 'Tecla para `press` (ex.: "Enter", "Escape").' },
        url: { type: 'string', description: 'URL de destino quando `action` for `navigate`.' },
        direction: { type: 'string', enum: ['down', 'up'], description: 'Direção para `scroll`.' },
        ms: { type: 'number', description: 'Tempo em ms para `wait_for`.' },
        targetDir: { type: 'string', description: 'Pasta relativa no espaço ativo para salvar caso o clique dispare download.' },
        filename: { type: 'string', description: 'Nome de arquivo opcional caso o clique dispare download.' },
        overwrite: { type: 'boolean', description: 'Substituir arquivo existente no download.' },
      },
    },
  },
  {
    name: 'web_run_script',
    description: 'Executa uma sequência declarativa de ações JSON na aba viva (`tabId`) em 1 única chamada (sem eval/JS arbitrário). Aceita `steps` e/ou `repeat` (`{ times, untilText?, stopWhenNoChange?, steps }`) com ações `snapshot`, `click`, `type`, `press`, `scroll`, `navigate`, `back`, `wait_for` e `sleep` (use `collect: true` em um passo ou `action: "snapshot"` para coletar texto de cada seção).',
    inputSchema: {
      type: 'object',
      required: ['tabId'],
      properties: {
        tabId: { type: 'string', description: 'ID da aba viva.' },
        steps: {
          type: 'array',
          items: { type: 'object' },
          description: 'Lista de passos declarativos, ex.: [{ "action": "snapshot" }, { "action": "click", "text": "Next" }].',
        },
        repeat: {
          type: 'object',
          description: 'Loop declarativo opcional: { "times": 10, "stopWhenNoChange": true, "untilText": "Fim", "steps": [{ "action": "snapshot" }, { "action": "click", "text": "Next" }] }.',
        },
        targetDir: { type: 'string', description: 'Pasta relativa no espaço ativo caso cliques disparem downloads.' },
        maxSteps: { type: 'number', description: 'Limite total de passos (padrão 25, máximo 50).' },
        timeoutMs: { type: 'number', description: 'Timeout total em ms (padrão 45000, máximo 90000).' },
      },
    },
  },
  {
    name: 'web_close',
    description: 'Fecha uma aba viva (`tabId`) quando terminar de usar.',
    inputSchema: {
      type: 'object',
      required: ['tabId'],
      properties: {
        tabId: { type: 'string', description: 'ID da aba viva para fechar.' },
      },
    },
  },
  {
    name: 'web_browse',
    description: 'Atalho único para abrir uma URL e extrair texto/links/botões (para fluxos interativos em SPAs/iframes, prefira web_open + web_snapshot + web_act/web_run_script).',
    inputSchema: {
      type: 'object',
      required: ['url'],
      properties: {
        url: { type: 'string', description: 'URL completa (http:// ou https://) da página ou portal.' },
        clickText: { type: 'string', description: 'Opcional: texto exato ou parcial de um botão/cartão/aba para clicar após abrir a página.' },
        clickSteps: {
          type: 'array',
          items: { type: 'string' },
          description: 'Opcional: sequência de textos de botões/subseções para clicar em ordem.',
        },
        collectSteps: { type: 'boolean', description: 'Se verdadeiro junto com clickSteps, coleta texto e links de cada etapa em `sections`.' },
        scrollToBottom: { type: 'boolean', description: 'Se verdadeiro, rola a página até o fim.' },
        waitMs: { type: 'number', description: 'Opcional: tempo extra em ms.' },
      },
    },
  },
  {
    name: 'web_download',
    description: 'Baixa um arquivo ou material (PDF, PPTX, DOCX, ZIP, PKT, etc.) de uma URL autenticada ou via clique JS (`tabId` ou `pageUrl` + `clickText`) salvando diretamente na pasta do espaço ativo no Lumen.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'URL do arquivo para baixar (obrigatória se não informar tabId/pageUrl + clickText).' },
        tabId: { type: 'string', description: 'Opcional: ID de uma aba viva já aberta e logada para disparar o download.' },
        pageUrl: { type: 'string', description: 'Opcional: URL da página onde está o botão/link JS que dispara o download.' },
        clickText: { type: 'string', description: 'Opcional: texto do botão/item que dispara o download via JavaScript.' },
        targetDir: { type: 'string', description: 'Pasta relativa dentro do espaço ativo (ex.: "Internet Networks"). Criada automaticamente se não existir.' },
        filename: { type: 'string', description: 'Nome de arquivo desejado (opcional).' },
        overwrite: { type: 'boolean', description: 'Se verdadeiro, substitui arquivo existente com o mesmo nome.' },
      },
    },
  },
  {
    name: 'web_login',
    description: 'Abre a janela segura de login do Lumen (sessão persistente com suporte a SSO e 2FA, reusando a mesma aba viva se `tabId` for informado).',
    inputSchema: {
      type: 'object',
      required: ['url'],
      properties: {
        url: { type: 'string', description: 'URL do portal onde o usuário deve fazer login.' },
        tabId: { type: 'string', description: 'Opcional: aba viva existente para exibir ao usuário.' },
      },
    },
  },
  {
    name: 'lumen_write_note',
    description: 'Cria ou atualiza uma nota Markdown (.md ou .markdown) dentro da pasta do espaço/cadeira ativo no Lumen (criando subpastas se necessário).',
    inputSchema: {
      type: 'object',
      required: ['path', 'content'],
      properties: {
        path: { type: 'string', description: 'Caminho relativo no espaço ativo terminando em .md ou .markdown (ex.: "Internet Networks/Modulo-1.md").' },
        content: { type: 'string', description: 'Conteúdo completo em Markdown da nota.' },
        append: { type: 'boolean', description: 'Se verdadeiro, acrescenta ao final da nota existente em vez de substituir.' },
      },
    },
  },
  {
    name: 'web_save_site_hint',
    description: 'Salva uma dica curta de navegação/estrutura para um domínio (ex.: caminho até os módulos, presença de iframe, botão de download) para poupar tokens em visitas futuras. Nunca salve senhas, tokens ou credenciais.',
    inputSchema: {
      type: 'object',
      required: ['hint'],
      properties: {
        url: { type: 'string', description: 'URL do portal (ex.: https://netacad.com/...).' },
        domain: { type: 'string', description: 'Domínio do portal (alternativa à URL, ex.: netacad.com).' },
        hint: { type: 'string', description: 'Dica concisa de navegação/estrutura (máx. 800 caracteres, sem segredos).' },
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
    if (!this.siteHints) throw new Error('Armazenamento de Site Hints indisponível.');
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

  async login({ url, tabId } = {}) {
    if (this.webTabs) return this.webTabs.login({ url, tabId });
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

  openTab(opts) {
    if (!this.webTabs) throw new Error('Gerenciador de abas vivas indisponível.');
    return this.webTabs.open(opts);
  }

  snapshotTab(opts) {
    if (!this.webTabs) throw new Error('Gerenciador de abas vivas indisponível.');
    return this.webTabs.snapshot(opts);
  }

  actTab(opts) {
    if (!this.webTabs) throw new Error('Gerenciador de abas vivas indisponível.');
    return this.webTabs.act(opts);
  }

  runScriptTab(opts) {
    if (!this.webTabs) throw new Error('Gerenciador de abas vivas indisponível.');
    return this.webTabs.runScript(opts);
  }

  closeTab(opts) {
    if (!this.webTabs) throw new Error('Gerenciador de abas vivas indisponível.');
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
      throw new Error('Nenhum espaço ou pasta de estudo ativo no Lumen. Abra um espaço antes de salvar notas.');
    }
    const cleanRel = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
    if (!cleanRel) throw new Error('Informe o caminho da nota (ex.: "Redes/Modulo-1.md").');
    if (!/\.(md|markdown)$/i.test(cleanRel)) {
      throw new Error('Apenas arquivos Markdown (.md ou .markdown) podem ser criados com lumen_write_note.');
    }
    const destAbs = this.vault.resolve(cleanRel);
    const normRel = this.vault.rel(destAbs);
    if (this.vault.isIgnored?.(normRel)) {
      throw new Error('Caminho oculto ou ignorado no Lumen.');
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
      throw new Error(`O clique em "${cleanClick}" na aba ${tabId} não iniciou um download.`);
    }
    const targetUrl = url ? validateHttpUrl(url) : (pageUrl ? validateHttpUrl(pageUrl) : '');
    if (!targetUrl) {
      throw new Error('Informe `url` ou `pageUrl` + `clickText` para baixar o material.');
    }
    const cleanPageUrl = pageUrl ? validateHttpUrl(pageUrl) : '';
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
          throw new Error('Este download exige autenticação e não foi possível abrir a janela de login.');
        }
        const auth = await this.openLoginWindowFn(cleanPageUrl || targetUrl);
        if (!auth?.authenticated) {
          throw new Error('Download cancelado: autenticação no portal não foi concluída.');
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
          throw new Error(retryDl?.error || 'Não foi possível baixar o material após o login.');
        }
        return retryDl;
      }
      if (!dl?.ok) {
        throw new Error(dl?.error || 'Não foi possível concluir o download pela sessão do navegador.');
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
  uniqueDestPath,
  parseContentDispositionFilename,
  extractHtmlLinks,
  stripHtmlToText,
};
