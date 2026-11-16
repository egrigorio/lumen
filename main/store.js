// Persistência do estado do app (flashcards, quizzes, histórico, configurações).
// Um único JSON em userData, salvo de forma atômica e com debounce.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const DEFAULTS = () => ({
  version: 1,
  settings: {
    vaultPath: null,
    dailyGoalXp: 60,
    theme: 'auto',
    aiConsent: false,
    aiModel: 'fast', // 'fast' (Gemini Flash) | 'quality' (Claude Sonnet) via agy
    subjects: {}, // id -> { name, emoji, color }
    ignoreNames: [
      'node_modules', '.git', 'build', '__pycache__', '.conda', '.cache', '.vscode', '__MACOSX',
      'managed_components', 'esp-idf', '.ipynb_checkpoints', 'venv', '.venv', 'dist', '.devcontainer',
      'littlefs_py_venv', 'token',
    ],
    ignorePaths: ['pecd/v6.1'],
  },
  cards: [],
  quizzes: [],
  reviews: [],
  quizAttempts: [],
  days: {}, // 'YYYY-MM-DD' -> { xp, seconds, reviews, correct, quizQ, quizCorrect, bySubject: { id: seconds } }
  fileMeta: {}, // relPath -> { status, confidence, lastOpened, seconds, starred }
  achievements: {}, // id -> timestamp
});

class Store {
  constructor(dir) {
    this.file = path.join(dir, 'lumen-data.json');
    this.data = DEFAULTS();
    this.timer = null;
    this.writing = Promise.resolve();
  }

  load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      const d = DEFAULTS();
      this.data = { ...d, ...raw, settings: { ...d.settings, ...(raw.settings || {}) } };
    } catch (err) {
      if (err.code !== 'ENOENT') {
        // Arquivo corrompido: salva uma cópia antes de recomeçar, para não perder histórico.
        try { fs.copyFileSync(this.file, `${this.file}.corrupt-${Date.now()}`); } catch {}
      }
      this.data = DEFAULTS();
    }
    return this.data;
  }

  replace(data) {
    this.data = data;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 400);
  }

  flush() {
    clearTimeout(this.timer);
    this.timer = null;
    const json = JSON.stringify(this.data);
    const tmp = `${this.file}.tmp`;
    this.writing = this.writing
      .then(() => fsp.writeFile(tmp, json))
      .then(() => fsp.rename(tmp, this.file))
      .catch((err) => console.error('[store] falha ao salvar', err));
    return this.writing;
  }

  flushSync() {
    if (!this.timer) return;
    clearTimeout(this.timer);
    this.timer = null;
    try {
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.data));
      fs.renameSync(tmp, this.file);
    } catch (err) {
      console.error('[store] falha ao salvar', err);
    }
  }
}

module.exports = { Store };
