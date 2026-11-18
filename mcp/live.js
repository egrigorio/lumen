#!/usr/bin/env node
// Ponte MCP (stdio) entre o agente do assistente e o documento aberto no Lumen.
// O agy inicia este processo por sessão; ele repassa tools/list e tools/call para o app por um socket local
// (LUMEN_SOCK, autenticado com LUMEN_TOKEN). As ferramentas em si ficam em main/agent.js e no renderer.
// Só escreve em stdout mensagens do protocolo.
const net = require('node:net');
const readline = require('node:readline');

const { LUMEN_SOCK, LUMEN_TOKEN, LUMEN_CHAT } = process.env;
const send = (m) => process.stdout.write(`${JSON.stringify(m)}\n`);

let seq = 0;
const waiting = new Map();
let socket = null;
function connect() {
  if (socket) return socket;
  socket = net.createConnection(LUMEN_SOCK);
  socket.write(`${JSON.stringify({ token: LUMEN_TOKEN })}\n`);
  let buf = '';
  socket.on('data', (d) => {
    buf += d;
    let n;
    while ((n = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, n);
      buf = buf.slice(n + 1);
      try {
        const m = JSON.parse(line);
        const w = waiting.get(m.id);
        if (w) { waiting.delete(m.id); w(m); }
      } catch {}
    }
  });
  const fail = () => { for (const w of waiting.values()) w({ error: 'O Lumen não está respondendo.' }); waiting.clear(); socket = null; };
  socket.on('error', fail);
  socket.on('close', fail);
  return socket;
}
const ask = (msg) => new Promise((resolve) => {
  const id = ++seq;
  waiting.set(id, resolve);
  connect().write(`${JSON.stringify({ id, chatId: LUMEN_CHAT, ...msg })}\n`);
});

readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  let m;
  try { m = JSON.parse(line); } catch { return; }
  if (m.id == null) return; // notificações
  const ok = (result) => send({ jsonrpc: '2.0', id: m.id, result });
  if (m.method === 'initialize') {
    ok({ protocolVersion: m.params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'lumen-doc', version: '1.0.0' },
      instructions: 'Ferramentas do documento aberto no Lumen ao lado da conversa. Leia com doc_read antes de editar com doc_edit.' });
  } else if (m.method === 'tools/list') {
    const r = await ask({ type: 'list' });
    ok(r.result || { tools: [] });
  } else if (m.method === 'tools/call') {
    const r = await ask({ type: 'call', name: m.params?.name, args: m.params?.arguments || {} });
    if (r.error) ok({ content: [{ type: 'text', text: `Erro: ${r.error}` }], isError: true });
    else ok({ content: [{ type: 'text', text: typeof r.result === 'string' ? r.result : JSON.stringify(r.result, null, 2) }] });
  } else {
    ok({});
  }
});
