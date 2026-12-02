import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

import {
  aggregateTopicStats,
  topicStatus,
  recommendedWeakTopics,
  buildTopicMapRows,
  buildRetryWrongQuiz,
} from '../renderer/js/lib/quiz-metrics.js';

const require = createRequire(import.meta.url);
const { Vault } = require('../main/vault.js');
const { indexSubjectIncremental, extractTopicsFromMarkdown, isMetaHeading, isExamPath, formatAgentsMd } = require('../main/subject-index.js');
const { AI } = require('../main/ai.js');

test('subject-index: extrai tópicos, detecta exames, grava AGENTS.md limpo e usa cache incremental por mtimeMs', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-subj-idx-'));
  const subj = path.join(root, 'Redes');
  fs.mkdirSync(path.join(subj, 'Exames'), { recursive: true });
  fs.writeFileSync(path.join(subj, '01-tcp-udp.md'), '# Introdução\n\n## TCP e Controle de Fluxo\nConteúdo.\n\n## UDP e Datagrams\nMais conteúdo.\n');
  fs.writeFileSync(path.join(subj, '02_roteamento_ospf.pdf'), '%PDF-1.4\n');
  fs.writeFileSync(path.join(subj, 'Exames', 'exame_2024.pdf'), '%PDF-1.4\n');
  fs.writeFileSync(
    path.join(subj, 'AGENTS.md'),
    '# Redes de Computadores\n\n## Notas do professor\nFocar em RFCs.\n\n## Tópicos\n- Camada Física\n',
  );

  const vault = new Vault();
  try {
    vault.configure({ root });

    const first = await indexSubjectIncremental({
      vault,
      subjectId: 'Redes',
      subjectName: 'Redes de Computadores',
      cacheEntry: null,
      writeAgents: true,
    });

    assert.strictEqual(first.reindexedCount, 3);
    assert.strictEqual(first.hasExams, true);
    assert.deepStrictEqual(first.examFiles, ['Redes/Exames/exame_2024.pdf']);
    assert.ok(first.topics.includes('Camada Física'));
    assert.ok(first.topics.includes('TCP e Controle de Fluxo'));
    assert.ok(first.topics.includes('UDP e Datagrams'));
    assert.ok(first.topics.includes('roteamento ospf'));
    assert.ok(!first.topics.includes('Introdução'));

    const agentsText = fs.readFileSync(path.join(subj, 'AGENTS.md'), 'utf8');
    assert.match(agentsText, /## Notas do professor/);
    assert.match(agentsText, /Focar em RFCs\./);
    assert.match(agentsText, /## Tópicos/);
    assert.match(agentsText, /- TCP e Controle de Fluxo/);
    assert.match(agentsText, /## Exames anteriores/);
    assert.match(agentsText, /`Redes\/Exames\/exame_2024\.pdf`/);
    // AGENTS.md nunca deve conter métricas numéricas ou timestamps internos
    assert.doesNotMatch(agentsText, /mtimeMs|updatedAt|\d+%/);

    // Segunda execução sem alterações: reindexedCount === 0
    const second = await indexSubjectIncremental({
      vault,
      subjectId: 'Redes',
      subjectName: 'Redes de Computadores',
      cacheEntry: first,
      writeAgents: true,
    });
    assert.strictEqual(second.reindexedCount, 0);
    assert.deepStrictEqual(second.topics, first.topics);

    // Modifica apenas 1 arquivo com mtime futuro: só 1 arquivo é relido
    const mdPath = path.join(subj, '01-tcp-udp.md');
    fs.writeFileSync(mdPath, '## TCP e Controle de Fluxo\n## BGP e Sistemas Autônomos\n');
    const future = new Date(Date.now() + 5000);
    fs.utimesSync(mdPath, future, future);

    const third = await indexSubjectIncremental({
      vault,
      subjectId: 'Redes',
      subjectName: 'Redes de Computadores',
      cacheEntry: second,
      writeAgents: true,
    });
    assert.strictEqual(third.reindexedCount, 1);
    assert.ok(third.topics.includes('BGP e Sistemas Autônomos'));
  } finally {
    vault.watcher?.close();
    clearTimeout(vault.debounce);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('subject-index: isExamPath e formatAgentsMd tratam variações comuns', () => {
  assert.strictEqual(isExamPath('Provas/P1_2023.pdf'), true);
  assert.strictEqual(isExamPath('exame-final.md'), true);
  assert.strictEqual(isExamPath('aulas/03-camada-rede.md'), false);

  const md = formatAgentsMd({
    subjectName: 'SO',
    topics: ['Escalonamento', 'Memória Virtual'],
    examFiles: [],
    existingText: '',
  });
  assert.match(md, /^# SO/);
  assert.match(md, /## Tópicos\n- Escalonamento\n- Memória Virtual/);
  assert.doesNotMatch(md, /## Exames anteriores/);
});

test('quiz-metrics: agrega estatísticas por tópico, recomenda fracos (<75%, max 3) e ordena mapa', () => {
  const attempts = [
    {
      spaceId: 'study-default',
      subject: 'Redes',
      t: 1000,
      answers: [
        { topic: 'TCP', correct: true },
        { topic: 'TCP', correct: true },
        { topic: 'TCP', correct: true },
        { topic: 'TCP', correct: true },
        { topic: 'UDP', correct: false },
        { topic: 'UDP', correct: false },
        { topic: 'DNS', correct: true },
        { topic: 'DNS', correct: false },
        { topic: 'HTTP', correct: true },
        { topic: 'HTTP', correct: true },
        { topic: 'HTTP', correct: false },
        { topic: 'ARP', correct: false },
      ],
    },
    {
      spaceId: 'other-space',
      subject: 'Redes',
      t: 2000,
      answers: [{ topic: 'TCP', correct: false }],
    },
  ];

  const stats = aggregateTopicStats(attempts, { spaceId: 'study-default', subjectId: 'Redes' });
  assert.strictEqual(stats.get('tcp').accuracy, 1);
  assert.strictEqual(stats.get('udp').accuracy, 0);
  assert.strictEqual(stats.get('dns').accuracy, 0.5);

  assert.strictEqual(topicStatus(null).status, 'new');
  assert.strictEqual(topicStatus(stats.get('tcp')).status, 'mastered');
  assert.strictEqual(topicStatus(stats.get('dns')).status, 'progress');
  assert.strictEqual(topicStatus(stats.get('udp')).status, 'weak');

  const recs = recommendedWeakTopics(stats, { threshold: 0.75, limit: 3 });
  assert.strictEqual(recs.length, 3);
  assert.strictEqual(recs[0].topic, 'UDP'); // 0% com 2 questões
  assert.strictEqual(recs[1].topic, 'ARP'); // 0% com 1 questão
  assert.strictEqual(recs[2].topic, 'DNS'); // 50%

  const rows = buildTopicMapRows({
    topics: ['TCP', 'BGP', 'UDP'],
    topicStats: stats,
  });
  const names = rows.map((r) => r.topic);
  assert.strictEqual(names[0], 'ARP'); // weak com 0% (ordem alfabética no empate)
  assert.strictEqual(names[1], 'UDP'); // weak com 0%
  assert.ok(names.indexOf('BGP') > names.indexOf('DNS')); // new depois de progress
  assert.strictEqual(names[names.length - 1], 'TCP'); // mastered por último
});

test('quiz-metrics: buildRetryWrongQuiz cria quiz transitório apenas com erradas', () => {
  const orig = { id: 'q1', title: 'Quiz Redes', subject: 'Redes', source: 'Redes/aula.md' };
  assert.strictEqual(buildRetryWrongQuiz(orig, []), null);

  const retry = buildRetryWrongQuiz(orig, [
    { q: 'P1?', options: ['A', 'B', 'C', 'D'], answer: 2, explain: 'Exp', topic: 'TCP' },
  ]);
  assert.strictEqual(retry.transient, true);
  assert.strictEqual(retry.subject, 'Redes');
  assert.strictEqual(retry.questions.length, 1);
  assert.strictEqual(retry.questions[0].topic, 'TCP');
});

test('AI.generate: suporta geração por cadeira com tópicos selecionados e modo de exames', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-ai-subject-'));
  const subjDir = path.join(dir, 'Redes');
  fs.mkdirSync(subjDir, { recursive: true });
  fs.writeFileSync(path.join(subjDir, 'aula.md'), '# TCP\nHandshake de 3 vias.\n');
  fs.writeFileSync(path.join(subjDir, 'exame_2024.md'), '# Exame 2024\nQuestão 1: Explique o SYN-ACK.\n');

  const promptsLog = path.join(dir, 'prompts.jsonl');
  const fakeBin = path.join(dir, 'opencode.js');
  fs.writeFileSync(fakeBin, `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const prompt = args[args.length - 1] || '';
fs.appendFileSync(${JSON.stringify(promptsLog)}, JSON.stringify(prompt) + '\\n');
const payload = {
  title: 'Quiz Redes',
  questions: [
    { q: 'O que é SYN-ACK?', options: ['A', 'B', 'C', 'D'], answer: 0, explain: 'Parte do handshake.', topic: 'TCP' }
  ]
};
console.log(JSON.stringify({ type: 'text', part: { type: 'text', text: JSON.stringify(payload) } }));
`, { mode: 0o755 });

  try {
    const ai = new AI({ agyBin: null, claudeBin: null, opencodeBin: fakeBin });
    const res = await ai.generate({
      id: 'job-subj-1',
      kind: 'quiz',
      provider: 'opencode',
      subjectDir: subjDir,
      subjectName: 'Redes',
      title: 'Redes',
      topics: ['TCP', 'Handshake'],
      examMode: 'exact',
      examFiles: [path.join(subjDir, 'exame_2024.md')],
      count: 5,
      lang: 'pt',
    });

    assert.strictEqual(res.questions.length, 1);
    assert.strictEqual(res.questions[0].topic, 'TCP');

    const logged = JSON.parse(fs.readFileSync(promptsLog, 'utf8').trim());
    assert.match(logged, /Tópicos prioritários escolhidos pelo estudante: TCP, Handshake/);
    assert.match(logged, /Modo de exames anteriores: priorize e inclua questões exatamente como escritas/);
    assert.match(logged, /Handshake de 3 vias/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('subject-index: filtro heurístico descarta sub-headings meta (NetAcad) e usa módulo como baseline', async () => {
  assert.strictEqual(isMetaHeading('1.0 Introduction'), true);
  assert.strictEqual(isMetaHeading('1.0.1 Why should I take this module?'), true);
  assert.strictEqual(isMetaHeading('1.0.2 Module Objectives'), true);
  assert.strictEqual(isMetaHeading('Packet Tracer Overview'), true);
  assert.strictEqual(isMetaHeading('Module Practice and Quiz'), true);
  assert.strictEqual(isMetaHeading('1.1.3 End Devices'), true);
  assert.strictEqual(isMetaHeading('TCP e Controle de Fluxo'), false);

  const md = [
    '# 1.0 Introduction',
    '## 1.0.1 Why should I take this module?',
    '## 1.0.2 Module Objectives',
    '### 1.1.3 Tiny Subsection',
    '## 1.2 Network Components',
    '## Summary',
    '## Check Your Understanding',
  ].join('\n');
  assert.deepStrictEqual(extractTopicsFromMarkdown(md), ['Network Components']);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-subj-meta-'));
  const subj = path.join(root, 'Internet Networks');
  fs.mkdirSync(subj, { recursive: true });
  fs.writeFileSync(
    path.join(subj, 'Module 01 - Networking Today.md'),
    '# 1.0 Introduction\n## 1.0.1 Why should I take this module?\n## 1.0.2 Module Objectives\n',
  );
  const vault = new Vault();
  try {
    vault.configure({ root });
    const res = await indexSubjectIncremental({
      vault,
      subjectId: 'Internet Networks',
      subjectName: 'Internet Networks',
      writeAgents: true,
    });
    assert.deepStrictEqual(res.topics, ['Module 01 Networking Today']);
  } finally {
    vault.watcher?.close();
    clearTimeout(vault.debounce);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('subject-index: síntese inteligente via IA é cacheada por mtimeMs, suporta force e cai no baseline se falhar', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-subj-ai-'));
  const subj = path.join(root, 'Redes');
  fs.mkdirSync(subj, { recursive: true });
  fs.writeFileSync(path.join(subj, 'Module 01 - Networking Today.md'), '## 1.0 Introduction\n## 1.2 Network Components\n');
  fs.writeFileSync(path.join(subj, 'Module 02 - Basic Switch.md'), '## 2.1 IOS Access\n## 2.2 Basic Device Configuration\n');

  const vault = new Vault();
  try {
    vault.configure({ root });
    let calls = 0;
    const fakeSynth = async () => {
      calls += 1;
      return ['Fundamentos de Redes', 'Configuração Básica de Switches', '1.0 Introduction'];
    };

    const first = await indexSubjectIncremental({
      vault,
      subjectId: 'Redes',
      subjectName: 'Redes',
      synthesizeTopics: fakeSynth,
    });
    assert.strictEqual(calls, 1);
    assert.strictEqual(first.aiSynthesized, true);
    // Mesmo que a IA devolva um título meta, o filtro de defesa descarta
    assert.deepStrictEqual(first.topics, ['Fundamentos de Redes', 'Configuração Básica de Switches']);

    // Segunda execução sem mudança de mtimeMs: zero chamadas de IA
    const second = await indexSubjectIncremental({
      vault,
      subjectId: 'Redes',
      subjectName: 'Redes',
      cacheEntry: first,
      synthesizeTopics: fakeSynth,
    });
    assert.strictEqual(calls, 1);
    assert.deepStrictEqual(second.topics, first.topics);

    // forceSynthesize: re-executa a síntese
    const forced = await indexSubjectIncremental({
      vault,
      subjectId: 'Redes',
      subjectName: 'Redes',
      cacheEntry: second,
      synthesizeTopics: fakeSynth,
      forceSynthesize: true,
    });
    assert.strictEqual(calls, 2);
    assert.strictEqual(forced.aiSynthesized, true);

    // Se a IA falhar, cai suavemente no baseline heurístico limpo
    const fallback = await indexSubjectIncremental({
      vault,
      subjectId: 'Redes',
      subjectName: 'Redes',
      cacheEntry: null,
      synthesizeTopics: async () => { throw new Error('offline'); },
    });
    assert.strictEqual(fallback.aiSynthesized, false);
    assert.ok(fallback.topics.includes('Network Components'));
    assert.ok(!fallback.topics.some((t) => /Introduction/i.test(t)));
  } finally {
    vault.watcher?.close();
    clearTimeout(vault.debounce);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('AI.synthesizeTopics: envia estrutura enxuta e devolve lista limpa de tópicos', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-ai-topics-'));
  const fakeBin = path.join(dir, 'opencode.js');
  fs.writeFileSync(fakeBin, `#!/usr/bin/env node
const payload = { topics: ['Fundamentos de Redes', 'Protocolos TCP/IP', 'Sub-redes IPv4'] };
console.log(JSON.stringify({ type: 'text', part: { type: 'text', text: JSON.stringify(payload) } }));
`, { mode: 0o755 });
  try {
    const ai = new AI({ agyBin: null, claudeBin: null, opencodeBin: fakeBin });
    const topics = await ai.synthesizeTopics({
      subjectName: 'Redes',
      files: ['Module 01 - Networking Today.md'],
      headings: ['Network Components'],
      provider: 'opencode',
    });
    assert.deepStrictEqual(topics, ['Fundamentos de Redes', 'Protocolos TCP/IP', 'Sub-redes IPv4']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
