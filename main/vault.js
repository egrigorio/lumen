// Acesso à pasta de estudo ("vault"): listagem, leitura, escrita de notas, índice, busca e watcher.
// Todos os caminhos recebidos do renderer são relativos ao vault e validados em resolve().
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const TEXT_SEARCH_EXT = new Set(['md', 'markdown', 'txt', 'rst', 'typ']);
const MAX_INDEX_FILES = 30000;
const backedUpIpynb = new Set();
const MAX_TEXT_BYTES = 2 * 1024 * 1024;

class Vault {
  constructor() {
    this.root = null;
    this.ignoreNames = new Set();
    this.ignorePaths = [];
    this.watcher = null;
    this.onChange = () => {};
    this.pending = new Set();
    this.debounce = null;
    this.index = null;
  }

  configure({ root, ignoreNames = [], ignorePaths = [] }) {
    const changedRoot = root !== this.root;
    this.root = root ? path.resolve(root) : null;
    this.ignoreNames = new Set(ignoreNames);
    this.ignorePaths = ignorePaths.map((p) => p.split('/').filter(Boolean).join('/'));
    this.index = null;
    if (changedRoot) this.watch();
  }

  resolve(rel = '') {
    if (!this.root) throw new Error('Nenhuma pasta de estudo configurada.');
    const normalized = String(rel || '').replace(/\\/g, '/');
    const abs = path.resolve(this.root, normalized);
    const relative = path.relative(this.root, abs);
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new Error('Caminho fora da pasta de estudo.');
    }
    return abs;
  }

  rel(abs) {
    return path.relative(this.root, abs).split(path.sep).join('/');
  }

  isIgnored(rel) {
    if (!rel) return false;
    const norm = String(rel).replace(/\\/g, '/');
    const parts = norm.split('/');
    for (const part of parts) {
      if (part.startsWith('.') || this.ignoreNames.has(part)) return true;
    }
    return this.ignorePaths.some((p) => norm === p || norm.startsWith(`${p}/`));
  }

  async list(rel = '') {
    const abs = this.resolve(rel);
    const entries = await fsp.readdir(abs, { withFileTypes: true });
    const out = [];
    for (const e of entries) {
      const childRel = rel ? `${rel}/${e.name}` : e.name;
      if (this.isIgnored(childRel)) continue;
      let isDir = e.isDirectory();
      if (e.isSymbolicLink()) {
        try { isDir = (await fsp.stat(path.join(abs, e.name))).isDirectory(); } catch { continue; }
      }
      out.push({ name: e.name, path: childRel, dir: isDir });
    }
    out.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name, 'pt', { numeric: true }) : a.dir ? -1 : 1));
    return out;
  }

  async stat(rel) {
    const s = await fsp.stat(this.resolve(rel));
    return { size: s.size, mtime: s.mtimeMs, dir: s.isDirectory() };
  }

  // `limit` (bytes) só pode subir o teto padrão; usado por notebooks, cujas saídas com imagens passam de 2 MB.
  async readText(rel, limit) {
    return this.readTextAbs(this.resolve(rel), limit);
  }

  async readTextAbs(abs, limit) {
    const s = await fsp.stat(abs);
    const max = Number.isFinite(limit) ? Math.min(Math.max(limit, MAX_TEXT_BYTES), 64 * 1024 * 1024) : MAX_TEXT_BYTES;
    if (s.size > max) {
      const fh = await fsp.open(abs, 'r');
      try {
        const buf = Buffer.alloc(max);
        await fh.read(buf, 0, max, 0);
        return { text: buf.toString('utf8'), truncated: true, mtime: s.mtimeMs, size: s.size };
      } finally { await fh.close(); }
    }
    return { text: await fsp.readFile(abs, 'utf8'), truncated: false, mtime: s.mtimeMs, size: s.size };
  }

  // Só escreve Markdown: o app cria/edita notas, nunca altera os materiais originais.
  async writeNote(rel, text) {
    if (!/\.(md|markdown)$/i.test(rel)) throw new Error('Só é possível salvar notas Markdown.');
    const abs = this.resolve(rel);
    await fsp.mkdir(path.dirname(abs), { recursive: true });
    const tmp = `${abs}.lumen-tmp`;
    await fsp.writeFile(tmp, text, 'utf8');
    await fsp.rename(tmp, abs);
    const s = await fsp.stat(abs);
    return { mtime: s.mtimeMs };
  }

  // Grava o JSON de um notebook. Só aceita .ipynb e só JSON válido (nunca grava um notebook quebrado).
  // Antes da primeira gravação sobre um arquivo existente nesta execução, o original vai para `backupDir`.
  async writeIpynb(rel, text, { backupDir } = {}) {
    if (!/\.ipynb$/i.test(rel)) throw new Error('Só é possível salvar notebooks .ipynb.');
    try { JSON.parse(text); } catch (err) { throw new Error(`JSON inválido: ${err.message}`); }
    const abs = this.resolve(rel);
    if (backupDir && !backedUpIpynb.has(abs)) {
      try {
        await fsp.access(abs);
        await fsp.mkdir(backupDir, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        await fsp.copyFile(abs, path.join(backupDir, `${stamp} ${path.basename(abs)}`));
      } catch (err) { if (err.code !== 'ENOENT') throw err; }
      backedUpIpynb.add(abs);
    }
    await fsp.mkdir(path.dirname(abs), { recursive: true });
    const tmp = `${abs}.lumen-tmp`;
    await fsp.writeFile(tmp, text, 'utf8');
    await fsp.rename(tmp, abs);
    const s = await fsp.stat(abs);
    return { mtime: s.mtimeMs };
  }

  async createNote(dirRel, name) {
    const base = name.replace(/[\\/:*?"<>|]/g, '-').replace(/\.md$/i, '').trim() || 'Nova nota';
    let candidate = `${base}.md`;
    for (let i = 2; ; i++) {
      const rel = dirRel ? `${dirRel}/${candidate}` : candidate;
      try { await fsp.access(this.resolve(rel)); candidate = `${base} ${i}.md`; } catch {
        await this.writeNote(rel, `# ${base}\n\n`);
        return rel;
      }
    }
  }

  // Parte final do nome que o usuário não edita: a extensão (ou ".flashcards.json"/".quiz.json" dos conjuntos de estudo).
  static fixedSuffix(name) {
    const m = /\.(flashcards|quiz)\.json$/i.exec(name);
    return m ? m[0] : path.extname(name);
  }

  // Valida o nome (sem extensão) digitado pelo usuário; devolve a mensagem de erro ou null.
  static checkBaseName(base) {
    if (!base || !base.trim()) return 'O nome não pode ficar vazio.';
    if (/[\\/:*?"<>|\u0000-\u001f]/.test(base)) return 'O nome não pode ter / \\ : * ? " < > |';
    if (base.startsWith('.')) return 'O nome não pode começar com ponto.';
    if (/[. ]$/.test(base) || /^\s/.test(base)) return 'O nome não pode começar com espaço nem terminar com espaço ou ponto.';
    if (Buffer.byteLength(base) > 200) return 'O nome é longo demais.';
    return null;
  }

  // Renomeia um arquivo (nunca pasta) mantendo a pasta e a extensão. Nunca sobrescreve: se já existe um
  // arquivo com o nome (sem distinguir maiúsculas), falha. Devolve o novo caminho relativo.
  async renameFile(rel, newBase) {
    if (typeof rel !== 'string' || typeof newBase !== 'string') throw new Error('Pedido inválido.');
    const from = this.resolve(rel);
    if (this.isIgnored(this.rel(from))) throw new Error('Esse arquivo não pode ser renomeado.');
    const base = newBase.trim();
    const bad = Vault.checkBaseName(base);
    if (bad) throw new Error(bad);
    const s = await fsp.stat(from);
    if (s.isDirectory()) throw new Error('Só arquivos podem ser renomeados.');
    const name = path.posix.basename(rel);
    const toName = base + Vault.fixedSuffix(name);
    if (toName === name) return rel;
    const dir = path.posix.dirname(rel);
    const toRel = dir === '.' ? toName : `${dir}/${toName}`;
    if (this.isIgnored(toRel)) throw new Error('Esse nome está reservado.');
    const to = this.resolve(toRel);
    if (path.dirname(to) !== path.dirname(from)) throw new Error('Nome inválido.');
    // Trocar só maiúsculas/minúsculas é o mesmo arquivo; fora isso, nada pode existir no destino.
    if (toName.toLowerCase() !== name.toLowerCase()) {
      const siblings = await fsp.readdir(path.dirname(from));
      if (siblings.some((n) => n.toLowerCase() === toName.toLowerCase())) throw new Error(`Já existe um arquivo chamado "${toName}".`);
    }
    await fsp.rename(from, to);
    this.index = null;
    return toRel;
  }

  // Caminho livre ao lado de `rel`, com sufixo (" (editado)", " (editado) 2"…).
  async freeName(rel, suffix) {
    const ext = path.extname(rel);
    const base = rel.slice(0, rel.length - ext.length) + suffix;
    for (let i = 1; ; i++) {
      const candidate = `${base}${i > 1 ? ` ${i}` : ''}${ext}`;
      try { await fsp.access(this.resolve(candidate)); } catch { return candidate; }
    }
  }

  // Novo documento do Word vazio; `write(abs)` grava o arquivo (main/docx.js).
  async createDocx(dirRel, name, write) {
    const base = name.replace(/[\\/:*?"<>|]/g, '-').replace(/\.docx$/i, '').trim() || 'Documento sem título';
    const rel = await this.freeName(dirRel ? `${dirRel}/${base}.docx` : `${base}.docx`, '');
    await write(this.resolve(rel));
    return rel;
  }

  // Nova apresentação vazia; `write(abs)` grava o arquivo (main/pptx.js).
  async createPptx(dirRel, name, write) {
    const base = name.replace(/[\\/:*?"<>|]/g, '-').replace(/\.pptx$/i, '').trim() || 'Apresentação sem título';
    const rel = await this.freeName(dirRel ? `${dirRel}/${base}.pptx` : `${base}.pptx`, '');
    await write(this.resolve(rel));
    return rel;
  }

  async createFolder(dirRel, name) {
    const clean = name.replace(/[\\/:*?"<>|]/g, '-').trim();
    if (!clean) throw new Error('Nome inválido.');
    const rel = dirRel ? `${dirRel}/${clean}` : clean;
    await fsp.mkdir(this.resolve(rel), { recursive: true });
    return rel;
  }

  // Copia arquivos externos para dentro do vault (arrastar e soltar / "Adicionar conteúdo").
  async importFiles(dirRel, sources) {
    const destDir = this.resolve(dirRel);
    const done = [];
    for (const src of sources) {
      const parsed = path.parse(src);
      let name = parsed.base;
      for (let i = 2; fs.existsSync(path.join(destDir, name)); i++) name = `${parsed.name} ${i}${parsed.ext}`;
      await fsp.cp(src, path.join(destDir, name), { recursive: true, errorOnExist: true, force: false });
      done.push(dirRel ? `${dirRel}/${name}` : name);
    }
    return done;
  }

  async buildIndex() {
    if (!this.root) return [];
    const files = [];
    const walk = async (rel) => {
      if (files.length >= MAX_INDEX_FILES) return;
      let entries;
      try { entries = await fsp.readdir(this.resolve(rel), { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        const childRel = rel ? `${rel}/${e.name}` : e.name;
        if (this.isIgnored(childRel)) continue;
        if (e.isDirectory()) await walk(childRel);
        else if (e.isFile()) {
          files.push(childRel);
          if (files.length >= MAX_INDEX_FILES) return;
        }
      }
    };
    await walk('');
    this.index = files;
    return files;
  }

  async getIndex() {
    return this.index || this.buildIndex();
  }

  async search(query, limit = 60) {
    const q = query.trim().toLowerCase();
    if (q.length < 2) return [];
    const files = await this.getIndex();
    const results = [];
    for (const rel of files) {
      if (results.length >= limit) break;
      const ext = rel.slice(rel.lastIndexOf('.') + 1).toLowerCase();
      if (!TEXT_SEARCH_EXT.has(ext)) continue;
      let text;
      try {
        const abs = this.resolve(rel);
        if ((await fsp.stat(abs)).size > MAX_TEXT_BYTES) continue;
        text = await fsp.readFile(abs, 'utf8');
      } catch { continue; }
      const lower = text.toLowerCase();
      let idx = lower.indexOf(q);
      if (idx === -1) continue;
      const matches = [];
      while (idx !== -1 && matches.length < 3) {
        const start = Math.max(0, lower.lastIndexOf('\n', idx) + 1);
        let end = lower.indexOf('\n', idx);
        if (end === -1) end = text.length;
        const line = text.slice(start, end);
        const col = idx - start;
        const from = Math.max(0, col - 60);
        matches.push({
          line: text.slice(0, idx).split('\n').length,
          before: (from > 0 ? '…' : '') + line.slice(from, col),
          match: line.slice(col, col + q.length),
          after: line.slice(col + q.length, col + q.length + 90),
        });
        idx = lower.indexOf(q, end);
      }
      results.push({ path: rel, matches });
    }
    return results;
  }

  // Notas que referem `rel` por [[wikilink]] ou link Markdown relativo.
  async backlinks(rel) {
    const files = await this.getIndex();
    const base = path.posix.basename(rel).replace(/\.(md|markdown)$/i, '');
    const fileName = path.posix.basename(rel);
    const needles = [`[[${base}]]`, `[[${base}|`, `[[${base}#`, `](${encodeURI(fileName)})`, `/${encodeURI(fileName)})`, `](${fileName})`, `/${fileName})`]
      .map((n) => n.toLowerCase());
    const out = [];
    for (const f of files) {
      if (f === rel || !/\.(md|markdown)$/i.test(f)) continue;
      try {
        const abs = this.resolve(f);
        if ((await fsp.stat(abs)).size > MAX_TEXT_BYTES) continue;
        const lower = (await fsp.readFile(abs, 'utf8')).toLowerCase();
        if (needles.some((n) => lower.includes(n))) out.push(f);
      } catch {}
      if (out.length >= 50) break;
    }
    return out;
  }

  watch() {
    if (this.watcher) { this.watcher.close(); this.watcher = null; }
    if (!this.root) return;
    try {
      // FSEvents no macOS: um único watcher recursivo, barato mesmo com pastas enormes.
      this.watcher = fs.watch(this.root, { recursive: true }, (_event, filename) => {
        if (!filename) return;
        const rel = filename.split(path.sep).join('/');
        if (this.isIgnored(rel) || rel.endsWith('.lumen-tmp')) return;
        this.pending.add(rel);
        clearTimeout(this.debounce);
        this.debounce = setTimeout(() => {
          const paths = [...this.pending];
          this.pending.clear();
          this.index = null;
          this.onChange(paths);
        }, 350);
      });
      this.watcher.on('error', (err) => console.error('[vault] watcher', err));
    } catch (err) {
      console.error('[vault] não foi possível observar a pasta', err);
    }
  }
}

module.exports = { Vault };
