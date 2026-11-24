// Conversas do Início (chat sobre a pasta de estudo inteira): um JSON por conversa em userData/chats.
// Fica fora do lumen-data.json, que o renderer carrega inteiro e o servidor MCP lê.
const fsp = require('node:fs/promises');
const path = require('node:path');

const MAX_BYTES = 4 * 1024 * 1024;
const validId = (id) => typeof id === 'string' && /^[\w-]{1,64}$/.test(id);

class ChatStore {
  constructor(dir) { this.dir = dir; }

  file(id) {
    if (!validId(id)) throw new Error('Conversa inválida.');
    return path.join(this.dir, `${id}.json`);
  }

  // Só os metadados, do mais recente para o mais antigo.
  async list() {
    let names = [];
    try { names = await fsp.readdir(this.dir); } catch { return []; }
    const out = [];
    for (const n of names) {
      if (!n.endsWith('.json')) continue;
      try {
        const c = JSON.parse(await fsp.readFile(path.join(this.dir, n), 'utf8'));
        if (validId(c.id)) out.push({ id: c.id, spaceId: c.spaceId || null, title: c.title || 'Conversa', createdAt: c.createdAt || 0, updatedAt: c.updatedAt || 0, count: (c.messages || []).length });
      } catch {}
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async get(id) {
    try { return JSON.parse(await fsp.readFile(this.file(id), 'utf8')); } catch { return null; }
  }

  async save(chat) {
    if (!chat || !validId(chat.id)) throw new Error('Conversa inválida.');
    const text = JSON.stringify(chat);
    if (text.length > MAX_BYTES) throw new Error('Conversa grande demais para salvar.');
    await fsp.mkdir(this.dir, { recursive: true });
    const target = this.file(chat.id);
    const tmp = `${target}.${process.pid}.tmp`;
    await fsp.writeFile(tmp, text);
    await fsp.rename(tmp, target);
    return true;
  }

  async delete(id) {
    await fsp.rm(this.file(id), { force: true });
    return true;
  }
}

module.exports = { ChatStore };
