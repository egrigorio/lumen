// Conversas do Início (chat sobre a pasta de estudo inteira): um JSON por conversa em userData/chats.
// Fica fora do lumen-data.json, que o renderer carrega inteiro e o servidor MCP lê.
// Imagens anexadas em mensagens são externalizadas em `<id>-assets/` para manter o JSON leve e evitar
// falhas ao salvar conversas longas ou com várias capturas coladas.
const crypto = require('node:crypto');
const fsp = require('node:fs/promises');
const path = require('node:path');

const MAX_BYTES = 32 * 1024 * 1024;
const validId = (id) => typeof id === 'string' && /^[\w-]{1,64}$/.test(id);

const EXT_BY_MIME = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/heic': 'heic',
  'image/heif': 'heif',
};

function parseImageDataUrl(dataUrl) {
  const m = /^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/i.exec(String(dataUrl || '').trim());
  if (!m) return null;
  return { mimeType: m[1].toLowerCase(), data: m[2] };
}

class ChatStore {
  constructor(dir, { maxBytes = MAX_BYTES } = {}) {
    this.dir = dir;
    this.maxBytes = maxBytes;
  }

  file(id) {
    if (!validId(id)) throw new Error('Invalid conversation.');
    return path.join(this.dir, `${id}.json`);
  }

  assetsDir(id) {
    if (!validId(id)) throw new Error('Invalid conversation.');
    return path.join(this.dir, `${id}-assets`);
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
        if (validId(c.id)) out.push({ id: c.id, spaceId: c.spaceId || null, title: c.title || 'Conversation', createdAt: c.createdAt || 0, updatedAt: c.updatedAt || 0, count: (c.messages || []).length });
      } catch {}
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async get(id) {
    let chat;
    try { chat = JSON.parse(await fsp.readFile(this.file(id), 'utf8')); } catch { return null; }
    if (!chat || !Array.isArray(chat.messages)) return chat;
    const dir = this.assetsDir(id);
    for (const msg of chat.messages) {
      if (!Array.isArray(msg?.images)) continue;
      for (const img of msg.images) {
        if (!img || img.dataUrl || !img.assetFile) continue;
        const safeName = path.basename(String(img.assetFile));
        try {
          const buf = await fsp.readFile(path.join(dir, safeName));
          const mime = img.mimeType || 'image/png';
          img.dataUrl = `data:${mime};base64,${buf.toString('base64')}`;
        } catch {}
      }
    }
    return chat;
  }

  async #externalizeImages(chat) {
    if (!Array.isArray(chat.messages)) return chat;
    const assetsDir = this.assetsDir(chat.id);
    let createdDir = false;
    const messages = [];
    for (const msg of chat.messages) {
      if (!msg || !Array.isArray(msg.images) || !msg.images.length) {
        messages.push(msg);
        continue;
      }
      const nextImages = [];
      for (const img of msg.images) {
        if (!img) continue;
        const parsed = parseImageDataUrl(img.dataUrl);
        if (parsed) {
          if (!createdDir) {
            await fsp.mkdir(assetsDir, { recursive: true });
            createdDir = true;
          }
          const buf = Buffer.from(parsed.data, 'base64');
          const hash = crypto.createHash('sha1').update(buf).digest('hex').slice(0, 16);
          const ext = EXT_BY_MIME[parsed.mimeType] || 'png';
          const assetFile = `${hash}.${ext}`;
          const dest = path.join(assetsDir, assetFile);
          try { await fsp.writeFile(dest, buf, { flag: 'wx' }); } catch (err) {
            if (err?.code !== 'EEXIST') await fsp.writeFile(dest, buf);
          }
          nextImages.push({ name: img.name || assetFile, mimeType: parsed.mimeType, assetFile });
        } else if (img.assetFile) {
          nextImages.push({ name: img.name || img.assetFile, mimeType: img.mimeType || 'image/png', assetFile: path.basename(String(img.assetFile)) });
        }
      }
      messages.push({ ...msg, images: nextImages });
    }
    return { ...chat, messages };
  }

  #fitWithinLimit(chat) {
    let text = JSON.stringify(chat);
    if (Buffer.byteLength(text, 'utf8') <= this.maxBytes) return text;

    // Compactação defensiva: reduz mensagens muito antigas/gigantes para nunca perder a conversa.
    const msgs = Array.isArray(chat.messages) ? chat.messages.map((m) => ({ ...m })) : [];
    const copy = { ...chat, messages: msgs };
    for (let i = 0; i < msgs.length && Buffer.byteLength(text, 'utf8') > this.maxBytes; i += 1) {
      if (typeof msgs[i].text === 'string' && msgs[i].text.length > 8000) {
        msgs[i].text = `${msgs[i].text.slice(0, 8000)}\n\n[older excerpt automatically trimmed to save conversation]`;
        text = JSON.stringify(copy);
      }
    }
    while (msgs.length > 2 && Buffer.byteLength(text, 'utf8') > this.maxBytes) {
      msgs.shift();
      text = JSON.stringify(copy);
    }
    return text;
  }

  async save(chat) {
    if (!chat || !validId(chat.id)) throw new Error('Invalid conversation.');
    await fsp.mkdir(this.dir, { recursive: true });
    const prepared = await this.#externalizeImages(chat);
    const text = this.#fitWithinLimit(prepared);
    const target = this.file(chat.id);
    const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
    await fsp.writeFile(tmp, text, 'utf8');
    await fsp.rename(tmp, target);
    return true;
  }

  async delete(id) {
    await fsp.rm(this.file(id), { force: true });
    await fsp.rm(this.assetsDir(id), { recursive: true, force: true });
    return true;
  }
}

module.exports = { ChatStore, MAX_BYTES };
