import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..');
const SERVER = path.join(ROOT, 'mcp', 'server.js');
const require = createRequire(import.meta.url);
const format = require(path.join(ROOT, 'mcp', 'format.js'));

// ---------- Fixture ----------
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-mcp-'));
const vault = path.join(tmp, 'vault');
const dataFile = path.join(tmp, 'lumen-data.json');
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function writeVaultFile(rel, content) {
  const abs = path.join(vault, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
}

writeVaultFile('redes/TCP.md', '# TCP\n\nO TCP estabelece conexão com um handshake de três vias.\nSYN, SYN-ACK, ACK.\n');
writeVaultFile('redes/slides.pdf', Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x00, 0x01, 0x02]));
writeVaultFile('algebra/notas.txt', 'Matrizes e determinantes.\n');
writeVaultFile('.git/config', '[core]\n');
writeVaultFile('redes/node_modules/x.js', 'module.exports = 1;\n');

fs.writeFileSync(dataFile, JSON.stringify({
  version: 1,
  settings: {
    vaultPath: vault,
    ignoreNames: ['node_modules', '.git'],
    ignorePaths: [],
    subjects: { redes: { name: 'Redes de Computadores' } },
  },
  // Um cartão do espaço migrado (sem spaceId) e um de outro espaço: só o primeiro conta (espaço ativo = padrão).
  cards: [
    { id: 'a', key: 'a', subject: 'redes', front: 'F', back: 'B', srs: { due: 0 } },
    { id: 'b', key: 'b', spaceId: 'outro', subject: 'redes', front: 'F2', back: 'B2', srs: { due: 0 } },
  ],
  quizzes: [],
  reviews: [
    ...Array.from({ length: 5 }, () => ({ t: Date.now(), c: 'x', s: 'redes', tp: 'Handshake', g: 1 })),
    ...Array.from({ length: 5 }, () => ({ t: Date.now(), c: 'y', spaceId: 'outro', s: 'redes', tp: 'Outro espaço', g: 1 })),
  ],
  quizAttempts: [],
}));

// ---------- Client helpers ----------
const states = new WeakMap();

function start() {
  const env = { ...process.env, LUMEN_DATA: dataFile };
  delete env.LUMEN_VAULT;
  const child = spawn(process.execPath, [SERVER], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  const st = { nextId: 1, pending: new Map(), buf: '', messages: [] };
  states.set(child, st);
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    st.buf += chunk;
    let nl;
    while ((nl = st.buf.indexOf('\n')) >= 0) {
      const line = st.buf.slice(0, nl).trim();
      st.buf = st.buf.slice(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      st.messages.push(msg);
      const waiter = st.pending.get(msg.id);
      if (waiter) {
        st.pending.delete(msg.id);
        waiter(msg);
      }
    }
  });
  child.stderr.resume();
  child.exited = new Promise((resolve) => child.once('exit', resolve));
  return child;
}

function requestRaw(child, method, params) {
  const st = states.get(child);
  const id = st.nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      st.pending.delete(id);
      reject(new Error(`timeout waiting for response to ${method}`));
    }, 10000);
    st.pending.set(id, (msg) => {
      clearTimeout(timer);
      resolve(msg);
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
}

// Returns the full JSON-RPC response (including error).
async function rpcRaw(child, method, params = {}) {
  return requestRaw(child, method, params);
}

// Returns the result, or rejects with the JSON-RPC error.
async function rpc(child, method, params = {}) {
  const msg = await requestRaw(child, method, params);
  if (msg.error) {
    const err = new Error(msg.error.message);
    err.code = msg.error.code;
    throw err;
  }
  return msg.result;
}

async function callTool(child, name, args = {}) {
  const result = await rpc(child, 'tools/call', { name, arguments: args });
  const text = result.content[0].text;
  const isError = result.isError === true;
  return { data: isError ? undefined : JSON.parse(text), isError, text };
}

async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const killer = setTimeout(() => child.kill(), 5000);
  child.stdin.end();
  await child.exited;
  clearTimeout(killer);
}

async function withServer(fn) {
  const child = start();
  try {
    return await fn(child);
  } finally {
    await stop(child);
  }
}

const readSet = (rel) => JSON.parse(fs.readFileSync(path.join(vault, rel), 'utf8'));

// ---------- Protocol ----------
test('initialize negotiates the protocol version and describes the server', () => withServer(async (child) => {
  const r = await rpc(child, 'initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'test', version: '0.0.0' },
  });
  assert.equal(r.protocolVersion, '2025-06-18');
  assert.equal(r.serverInfo.name, 'lumen');
  assert.equal(typeof r.instructions, 'string');
  assert.ok(r.instructions.length > 0);
  assert.ok(r.capabilities.tools);

  const fallback = await rpc(child, 'initialize', { protocolVersion: '1999-01-01' });
  assert.ok(['2025-06-18', '2025-03-26', '2024-11-05'].includes(fallback.protocolVersion));
}));

test('tools/list exposes the seven lumen tools with object input schemas', () => withServer(async (child) => {
  const names = [
    'lumen_overview', 'lumen_list_files', 'lumen_read_file', 'lumen_search',
    'lumen_list_study_sets', 'lumen_create_flashcards', 'lumen_create_quiz',
  ];
  const { tools } = await rpc(child, 'tools/list');
  const byName = new Map(tools.map((t) => [t.name, t]));
  assert.equal(tools.length, 7);
  for (const name of names) {
    assert.ok(byName.has(name), `missing tool ${name}`);
    assert.equal(byName.get(name).inputSchema.type, 'object');
  }
}));

test('ping returns an empty result', () => withServer(async (child) => {
  assert.deepEqual(await rpc(child, 'ping'), {});
}));

test('unknown method returns JSON-RPC error -32601', () => withServer(async (child) => {
  const msg = await rpcRaw(child, 'no/such/method');
  assert.equal(msg.error.code, -32601);
}));

test('notifications produce no response', () => withServer(async (child) => {
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  const pong = await rpcRaw(child, 'ping');
  const st = states.get(child);
  assert.equal(st.messages.length, 1, 'only the ping should have been answered');
  assert.equal(st.messages[0].id, pong.id);
}));

test('prompts/list returns three prompts and prompts/get builds a user message', () => withServer(async (child) => {
  const { prompts } = await rpc(child, 'prompts/list');
  assert.equal(prompts.length, 3);
  const got = await rpc(child, 'prompts/get', {
    name: 'quiz_from_file',
    arguments: { path: 'redes/TCP.md', count: '5' },
  });
  assert.equal(got.messages[0].role, 'user');
  assert.equal(got.messages[0].content.type, 'text');
  assert.match(got.messages[0].content.text, /redes\/TCP\.md/);
}));

// ---------- Reading the vault ----------
test('lumen_overview lists courses and weak topics', () => withServer(async (child) => {
  const { data } = await callTool(child, 'lumen_overview');
  assert.equal(data.vaultPath, vault);
  const redes = data.courses.find((c) => c.id === 'redes');
  assert.ok(redes, 'redes course missing');
  assert.equal(redes.name, 'Redes de Computadores');
  assert.ok(data.courses.some((c) => c.id === 'algebra'));
  const handshake = data.weakTopics.find((t) => t.topic === 'Handshake');
  assert.ok(handshake, 'Handshake weak topic missing');
  assert.equal(handshake.course, 'redes');
  assert.equal(handshake.accuracy, 0);
  // Dados de outro espaço não aparecem.
  assert.ok(!data.weakTopics.some((t) => t.topic === 'Outro espaço'), 'weak topic from another space leaked');
  assert.equal(redes.flashcards, 1);
}));

test('lumen_list_files hides ignored entries and lists recursively', () => withServer(async (child) => {
  const root = await callTool(child, 'lumen_list_files');
  const rootPaths = root.data.entries.map((e) => e.path);
  assert.ok(rootPaths.includes('redes'));
  assert.ok(rootPaths.includes('algebra'));
  assert.ok(!rootPaths.some((p) => p.startsWith('.git')), '.git must be hidden');

  const redes = await callTool(child, 'lumen_list_files', { path: 'redes' });
  const redesPaths = redes.data.entries.map((e) => e.path);
  assert.ok(redesPaths.includes('redes/TCP.md'));
  assert.ok(!redesPaths.some((p) => p.includes('node_modules')), 'node_modules must be hidden');

  const recursive = await callTool(child, 'lumen_list_files', { path: 'redes', recursive: true });
  assert.ok(recursive.data.files.includes('redes/TCP.md'));
  assert.ok(!recursive.data.files.some((f) => f.includes('node_modules')));
}));

test('lumen_read_file returns text, binary paths and rejects escapes and hidden files', () => withServer(async (child) => {
  const text = await callTool(child, 'lumen_read_file', { path: 'redes/TCP.md' });
  assert.equal(text.isError, false);
  assert.equal(text.data.kind, 'text');
  assert.match(text.data.text, /handshake/);

  const binary = await callTool(child, 'lumen_read_file', { path: 'redes/slides.pdf' });
  assert.equal(binary.isError, false);
  assert.equal(binary.data.kind, 'binary');
  assert.equal(binary.data.absolutePath, path.join(vault, 'redes', 'slides.pdf'));

  const escaped = await callTool(child, 'lumen_read_file', { path: '../outside.txt' });
  assert.equal(escaped.isError, true);

  const hidden = await callTool(child, 'lumen_read_file', { path: 'redes/node_modules/x.js' });
  assert.equal(hidden.isError, true);
}));

test('lumen_search finds notes by text and by file name', () => withServer(async (child) => {
  const byText = await callTool(child, 'lumen_search', { query: 'handshake' });
  assert.ok(byText.data.textMatches.some((m) => m.path === 'redes/TCP.md'));

  const byName = await callTool(child, 'lumen_search', { query: 'tcp' });
  assert.ok(byName.data.nameMatches.includes('redes/TCP.md'));
}));

// ---------- Writing study sets ----------
test('lumen_create_flashcards writes the file and skips invalid cards', () => withServer(async (child) => {
  const { data, isError } = await callTool(child, 'lumen_create_flashcards', {
    course: 'redes',
    title: 'Camada de Transporte',
    cards: [
      { front: 'Porta', back: 'Identifica o processo de destino', topic: 'Transporte' },
      { front: '', back: 'sem frente' },
    ],
  });
  assert.equal(isError, false);
  assert.equal(data.saved, 'redes/lumen/camada-de-transporte.flashcards.json');
  assert.equal(data.skipped, 1);
  assert.ok(data.warnings.length >= 1);

  const onDisk = readSet('redes/lumen/camada-de-transporte.flashcards.json');
  assert.equal(onDisk.lumen, 'flashcards');
  assert.equal(onDisk.cards.length, 1);
  assert.equal(onDisk.cards[0].front, 'Porta');
}));

test('lumen_create_flashcards in append mode adds only new cards', () => withServer(async (child) => {
  const first = await callTool(child, 'lumen_create_flashcards', {
    course: 'redes', title: 'Append Teste', cards: [{ front: 'Porta', back: 'A' }],
  });
  assert.equal(first.isError, false);

  const second = await callTool(child, 'lumen_create_flashcards', {
    course: 'redes', title: 'Append Teste',
    cards: [{ front: 'Porta', back: 'A repetida' }, { front: 'Handshake', back: 'SYN, SYN-ACK, ACK' }],
  });
  assert.equal(second.isError, false);
  assert.equal(second.data.added, 1);
  assert.equal(second.data.totalInFile, 2);

  const onDisk = readSet('redes/lumen/append-teste.flashcards.json');
  assert.deepEqual(onDisk.cards.map((c) => c.front), ['Porta', 'Handshake']);
}));

test('lumen_create_flashcards in replace mode overwrites the file', () => withServer(async (child) => {
  await callTool(child, 'lumen_create_flashcards', {
    course: 'redes', title: 'Replace Teste', cards: [{ front: 'A', back: '1' }, { front: 'B', back: '2' }],
  });
  const replaced = await callTool(child, 'lumen_create_flashcards', {
    course: 'redes', title: 'Replace Teste', mode: 'replace', cards: [{ front: 'C', back: '3' }],
  });
  assert.equal(replaced.isError, false);
  const onDisk = readSet('redes/lumen/replace-teste.flashcards.json');
  assert.deepEqual(onDisk.cards.map((c) => c.front), ['C']);
}));

test('lumen_create_flashcards in fail mode refuses to overwrite', () => withServer(async (child) => {
  await callTool(child, 'lumen_create_flashcards', {
    course: 'redes', title: 'Fail Teste', cards: [{ front: 'A', back: '1' }],
  });
  const again = await callTool(child, 'lumen_create_flashcards', {
    course: 'redes', title: 'Fail Teste', mode: 'fail', cards: [{ front: 'B', back: '2' }],
  });
  assert.equal(again.isError, true);
  assert.match(again.text, /already exists/);
}));

test('lumen_create_flashcards rejects an unknown course', () => withServer(async (child) => {
  const res = await callTool(child, 'lumen_create_flashcards', {
    course: 'inexistente', title: 'Sem Curso', cards: [{ front: 'A', back: '1' }],
  });
  assert.equal(res.isError, true);
}));

test('lumen_create_flashcards accepts the course display name', () => withServer(async (child) => {
  const res = await callTool(child, 'lumen_create_flashcards', {
    course: 'Redes de Computadores', title: 'Por Nome', cards: [{ front: 'A', back: '1' }],
  });
  assert.equal(res.isError, false);
  assert.equal(res.data.course, 'redes');
  assert.equal(res.data.saved, 'redes/lumen/por-nome.flashcards.json');
  assert.ok(fs.existsSync(path.join(vault, 'redes', 'lumen', 'por-nome.flashcards.json')));
}));

test('lumen_create_quiz writes the .quiz.json file', () => withServer(async (child) => {
  const res = await callTool(child, 'lumen_create_quiz', {
    course: 'redes',
    title: 'Quiz Transporte',
    questions: [{
      q: 'Qual é o tamanho mínimo do cabeçalho TCP?',
      options: ['20 bytes', '8 bytes', '32 bytes', '64 bytes'],
      answer: 0,
      explain: 'O cabeçalho TCP mínimo tem 20 bytes.',
      topic: 'TCP',
    }],
  });
  assert.equal(res.isError, false);
  assert.equal(res.data.saved, 'redes/lumen/quiz-transporte.quiz.json');
  const onDisk = readSet('redes/lumen/quiz-transporte.quiz.json');
  assert.equal(onDisk.lumen, 'quiz');
  assert.equal(onDisk.questions.length, 1);
  assert.equal(onDisk.questions[0].answer, 0);
}));

test('lumen_create_quiz rejects a set where every question is invalid', () => withServer(async (child) => {
  const res = await callTool(child, 'lumen_create_quiz', {
    course: 'redes',
    title: 'Quiz Invalido',
    questions: [{ q: 'Pergunta?', options: ['a', 'b'], answer: 5 }],
  });
  assert.equal(res.isError, true);
  assert.equal(fs.existsSync(path.join(vault, 'redes', 'lumen', 'quiz-invalido.quiz.json')), false);
}));

test('lumen_list_study_sets lists created sets with item counts', () => withServer(async (child) => {
  await callTool(child, 'lumen_create_flashcards', {
    course: 'redes', title: 'Lista Teste', cards: [{ front: 'A', back: '1' }, { front: 'B', back: '2' }],
  });
  await callTool(child, 'lumen_create_quiz', {
    course: 'redes', title: 'Lista Quiz',
    questions: [{ q: 'Pergunta?', options: ['sim', 'não'], answer: 1 }],
  });
  const { data, isError } = await callTool(child, 'lumen_list_study_sets', { course: 'redes' });
  assert.equal(isError, false);
  const flash = data.sets.find((s) => s.path === 'redes/lumen/lista-teste.flashcards.json');
  assert.ok(flash, 'flashcard set not listed');
  assert.equal(flash.kind, 'flashcards');
  assert.equal(flash.items, 2);
  assert.equal(flash.title, 'Lista Teste');
  const quiz = data.sets.find((s) => s.path === 'redes/lumen/lista-quiz.quiz.json');
  assert.ok(quiz, 'quiz set not listed');
  assert.equal(quiz.kind, 'quiz');
  assert.equal(quiz.items, 1);
}));

// ---------- format.js ----------
test('slugify strips accents and punctuation', () => {
  assert.equal(format.slugify('Análise Léxica — Cap. 2'), 'analise-lexica-cap-2');
});

test('kindOfPath recognises both study set suffixes and rejects plain json', () => {
  assert.equal(format.kindOfPath('redes/lumen/a.flashcards.json'), 'flashcards');
  assert.equal(format.kindOfPath('redes/lumen/a.quiz.json'), 'quiz');
  assert.equal(format.kindOfPath('redes/lumen/a.json'), null);
});

test('normalizeFlashcards dedupes cards with the same front', () => {
  const res = format.normalizeFlashcards({
    title: 'T',
    cards: [{ front: 'A', back: '1' }, { front: 'A', back: '2' }],
  });
  assert.equal(res.ok, true);
  assert.equal(res.value.cards.length, 1);
  assert.equal(res.skipped, 1);
});

test('normalizeQuiz rejects questions with duplicate options', () => {
  const res = format.normalizeQuiz({
    title: 'T',
    questions: [{ q: 'Q?', options: ['a', 'a', 'b'], answer: 0 }],
  });
  assert.equal(res.ok, false);
  assert.match(res.errors.join(' '), /distinct/);
});

test('notifica mcp_event pelo socket sem alterar stdout quando LUMEN_SOCK está definido', async () => {
  const sock = path.join(tmp, 'mcp-obs.sock');
  const events = [];
  const server = net.createServer((socket) => {
    let buf = '';
    socket.on('data', (d) => {
      buf += d;
      for (const line of buf.split('\n').filter(Boolean)) {
        try {
          const msg = JSON.parse(line);
          if (msg.type === 'mcp_event') events.push(msg);
        } catch {}
      }
    });
  });
  await new Promise((r) => server.listen(sock, r));

  const env = {
    ...process.env,
    LUMEN_DATA: dataFile,
    LUMEN_SOCK: sock,
    LUMEN_TOKEN: 'tok-123',
    LUMEN_CHAT: 'chat-obs',
  };
  delete env.LUMEN_VAULT;
  const child = spawn(process.execPath, [SERVER], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  const st = { nextId: 1, pending: new Map(), buf: '', messages: [] };
  states.set(child, st);
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    st.buf += chunk;
    let nl;
    while ((nl = st.buf.indexOf('\n')) >= 0) {
      const line = st.buf.slice(0, nl).trim();
      st.buf = st.buf.slice(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      const w = st.pending.get(msg.id);
      if (w) { st.pending.delete(msg.id); w(msg); }
    }
  });
  child.stderr.resume();
  child.exited = new Promise((r) => child.once('exit', r));
  try {
    const listed = await rpc(child, 'tools/list');
    assert.ok(listed.tools.length >= 7);
    await callTool(child, 'lumen_overview');
    await new Promise((r) => setTimeout(r, 80));
    assert.ok(events.some((e) => e.server === 'lumen' && e.event === 'list' && e.chatId === 'chat-obs'));
    assert.ok(events.some((e) => e.server === 'lumen' && e.event === 'call' && e.chatId === 'chat-obs'));
  } finally {
    await stop(child);
    server.close();
  }
});
