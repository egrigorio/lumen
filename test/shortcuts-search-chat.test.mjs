import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

import { pickMatchIndexForLine, pickRangeIndexForLine } from '../renderer/js/find.js';

const require = createRequire(import.meta.url);
const { ChatStore } = require('../main/chats.js');

test('ChatStore: externaliza imagens base64 em <id>-assets, reidrata no get e limpa no delete', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-chatstore-'));
  try {
    const store = new ChatStore(dir);
    // Simula 3 imagens grandes (> 5 MB somadas) que antes estouravam o limite de 4 MB.
    const bigPng = Buffer.alloc(1.5 * 1024 * 1024, 0x42).toString('base64');
    const dataUrl = `data:image/png;base64,${bigPng}`;
    const chat = {
      id: 'chat-big-img',
      title: 'Conversa com prints',
      createdAt: 1000,
      updatedAt: 2000,
      messages: [
        {
          role: 'user',
          text: 'Analise estes prints',
          images: [
            { name: 'p1.png', mimeType: 'image/png', dataUrl },
            { name: 'p2.png', mimeType: 'image/png', dataUrl },
            { name: 'p3.png', mimeType: 'image/png', dataUrl },
          ],
          t: 1500,
        },
      ],
    };

    assert.equal(await store.save(chat), true);
    const jsonSize = fs.statSync(path.join(dir, 'chat-big-img.json')).size;
    // O JSON salvo deve ficar minúsculo (< 10 KB), sem os base64 inline.
    assert.ok(jsonSize < 10 * 1024, `esperado JSON leve, veio ${jsonSize} bytes`);

    const loaded = await store.get('chat-big-img');
    assert.equal(loaded.messages[0].images.length, 3);
    assert.equal(loaded.messages[0].images[0].dataUrl, dataUrl);

    const listed = await store.list();
    assert.equal(listed.length, 1);
    assert.equal(listed[0].id, 'chat-big-img');

    await store.delete('chat-big-img');
    assert.equal(fs.existsSync(path.join(dir, 'chat-big-img.json')), false);
    assert.equal(fs.existsSync(path.join(dir, 'chat-big-img-assets')), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ChatStore: compacta conversas de texto gigantes em vez de falhar ao salvar', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-chatstore-limit-'));
  try {
    const store = new ChatStore(dir, { maxBytes: 20 * 1024 });
    const huge = 'X'.repeat(15000);
    const chat = {
      id: 'chat-huge-text',
      title: 'Conversa longa',
      createdAt: 1000,
      updatedAt: 2000,
      messages: [
        { role: 'user', text: 'Primeira pergunta', t: 1001 },
        { role: 'bot', text: huge, t: 1002 },
        { role: 'user', text: 'Segunda pergunta', t: 1003 },
        { role: 'bot', text: huge, t: 1004 },
        { role: 'user', text: 'Última pergunta', t: 1005 },
      ],
    };
    assert.equal(await store.save(chat), true);
    const savedSize = fs.statSync(path.join(dir, 'chat-huge-text.json')).size;
    assert.ok(savedSize <= 20 * 1024);
    const loaded = await store.get('chat-huge-text');
    assert.equal(loaded.messages[loaded.messages.length - 1].text, 'Última pergunta');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('find helpers: pickMatchIndexForLine e pickRangeIndexForLine levam direto para a linha encontrada', () => {
  const text = 'Linha 1: TCP\nLinha 2: UDP\nLinha 3: TCP de novo\nLinha 4: BGP\nLinha 5: TCP final';
  const matches = [];
  const needle = 'tcp';
  const low = text.toLowerCase();
  for (let i = low.indexOf(needle); i !== -1; i = low.indexOf(needle, i + needle.length)) {
    matches.push([i, i + needle.length]);
  }
  assert.equal(matches.length, 3);
  assert.equal(pickMatchIndexForLine(text, matches, 1), 0);
  assert.equal(pickMatchIndexForLine(text, matches, 3), 1);
  assert.equal(pickMatchIndexForLine(text, matches, 5), 2);

  const mkRange = (start, end) => ({
    startContainer: {
      parentElement: {
        closest: () => ({
          getAttribute: (attr) => (attr === 'data-src-start' ? String(start) : String(end)),
        }),
      },
    },
  });
  const ranges = [mkRange(1, 2), mkRange(10, 12), mkRange(25, 30)];
  assert.equal(pickRangeIndexForLine(ranges, 11), 1);
  assert.equal(pickRangeIndexForLine(ranges, 28), 2);
  assert.equal(pickRangeIndexForLine(ranges, 1), 0);
});
