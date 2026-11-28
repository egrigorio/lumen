// Assistente de Ajuda exclusivo para dúvidas sobre funcionalidades, atalhos e uso do Lumen.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const LUMEN_HELP_KNOWLEDGE = `# Manual rápido do Lumen

- **Espaços e Modos**: Na tela inicial, você organiza pastas por modo (**Estudo** ou **Trabalho**). Pastas de exemplo podem ser removidas pelo menu ⋯ → "Remover do Lumen".
- **Abas temporárias e fixas**: 1 clique na barra lateral abre em aba temporária (título em itálico). Duplo clique na barra lateral, duplo clique na aba ou editar o arquivo fixa a aba.
- **Atalhos principais**:
  - \`⌘P\` / \`⌘K\` (Windows: \`Ctrl+P\` / \`Ctrl+K\`): abrir rapidamente / buscar arquivos e comandos.
  - \`⌘\\\` (Windows: \`Ctrl+\\\`): mostrar ou ocultar a barra lateral.
  - \`⌘,\` (Windows: \`Ctrl+,\`): abrir Configurações.
  - \`⌥⌘I\` (Windows: \`Ctrl+Alt+I\`): mostrar ou ocultar o inspetor lateral.
  - \`⌘F\`: buscar dentro do documento aberto.
  - \`⌥\` + clique (ou arrastar aba para a direita): abrir dois arquivos lado a lado.
- **Leitores e Editores**: Suporta PDF (miniaturas, zoom e marcadores), Markdown (\`[[wikilinks]]\`, KaTeX, blocos de código), notebooks \`.ipynb\`, \`.zip\`, além de edição de \`.docx\` e \`.pptx\` (sempre pedindo confirmação antes de alterar o arquivo original).
- **Estudo ativo (modo Estudo)**: Flashcards com repetição espaçada (SRS), quizzes de múltipla escolha, pontos fracos, XP e sequência diária.
- **Conectar agente externo**: Em *Agente de IA* (ou no onboarding), você pode instalar o servidor MCP do Lumen com 1 clique para Claude Code, Claude Desktop, Cursor, Windsurf, Antigravity, VS Code e OpenCode, além de copiar o contexto do app.
- **Privacidade**: Tudo fica salvo localmente no computador (\`lumen-data.json\`); nada é enviado à nuvem sem ação explícita sua.`;

const FAQ_ENTRIES = [
  {
    keywords: ['aba', 'abas', 'temporaria', 'temporária', 'preview', 'fixar', 'italico', 'itálico', 'poluindo'],
    answer: 'Um **clique simples** na barra lateral abre o arquivo numa **aba temporária** (título em *itálico*) que é substituída ao clicar em outro arquivo. Para **fixar** a aba, dê **duplo clique** no arquivo na barra lateral, **duplo clique** na própria aba lá em cima, ou comece a editar o arquivo.',
  },
  {
    keywords: ['exemplo', 'exemplos', 'apagar', 'remover', 'deletar', 'pasta', 'espaco', 'espaço'],
    answer: 'As pastas de exemplo servem para explorar os recursos do Lumen. Para removê-las da tela inicial, clique no botão **⋯** do cartão (ou clique com o botão direito) e escolha **Remover do Lumen**. Os seus dados e outros espaços não são afetados.',
  },
  {
    keywords: ['flashcard', 'flashcards', 'revisao', 'revisão', 'srs', 'repeticao', 'repetição', 'quiz', 'quizzes'],
    answer: 'No modo **Estudo**, você pode revisar **Flashcards** com repetição espaçada (SRS) e responder **Quizzes**. O Lumen importa automaticamente arquivos `.flashcards.json` e `.quiz.json` colocados na subpasta `lumen/` de cada cadeira, ou flashcards escritos direto nas notas Markdown.',
  },
  {
    keywords: ['atalho', 'atalhos', 'teclado', 'cmd', 'ctrl', 'buscar', 'busca', 'dividir', 'lado'],
    answer: 'Atalhos principais do Lumen:\n- **⌘P** (Windows: **Ctrl+P**): busca rápida de arquivos e comandos\n- **⌘\\** (Windows: **Ctrl+\\**): alternar barra lateral\n- **⌘,** (Windows: **Ctrl+,**): abrir Configurações\n- **⌘F** (Windows: **Ctrl+F**): buscar no documento aberto\n- **⌥ + clique** (Windows: **Alt + clique**): abrir arquivo lado a lado',
  },
  {
    keywords: ['agente', 'mcp', 'claude', 'cursor', 'opencode', 'windsurf', 'antigravity', 'vscode'],
    answer: 'Na aba **Agente de IA** (ou no passo 3 do onboarding), escolha seu agente favorito e clique em **Conectar agente** para instalar a ponte do Lumen automaticamente. Depois, use **Copiar instruções** e cole na primeira conversa com o agente.',
  },
  {
    keywords: ['pdf', 'docx', 'word', 'pptx', 'powerpoint', 'markdown', 'editar', 'original'],
    answer: 'O Lumen lê PDFs (com miniaturas e marcadores), Markdown (`[[wikilinks]]` e fórmulas LaTeX), `.ipynb`, `.zip`, e edita `.docx` e `.pptx`. Antes de editar um `.docx` ou `.pptx` pela primeira vez, o app pergunta se você quer **editar o original** ou **editar uma cópia**.',
  },
  {
    keywords: ['dado', 'dados', 'privacidade', 'local', 'nuvem', 'onde', 'salvo', 'backup'],
    answer: 'Seus arquivos nunca saem do computador por conta própria: notas, flashcards, progresso e configurações ficam salvos localmente em `lumen-data.json`. O app só envia conteúdo para IA quando você solicita uma geração ou usa o assistente.',
  },
];

const LUMEN_HINT_WORDS = [
  'lumen', 'app', 'aplicativo', 'aba', 'abas', 'pasta', 'pastas', 'espaço', 'espaco', 'modo', 'estudo', 'trabalho',
  'flashcard', 'flashcards', 'quiz', 'quizzes', 'revisão', 'revisao', 'pdf', 'docx', 'pptx', 'markdown', 'atalho',
  'configuração', 'configuracao', 'configurações', 'configuracoes', 'agente', 'mcp', 'exemplo', 'onboarding',
  'inspetor', 'barra', 'tema', 'escuro', 'claro', 'fonte', 'dados', 'privacidade', 'cadeira', 'cadeiras', 'como',
];

function normalizeText(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function answerOfflineHelp(question) {
  const norm = normalizeText(question);
  if (!norm.trim()) {
    return 'Escreva sua dúvida sobre o Lumen (por exemplo: abas temporárias, atalhos, flashcards ou pastas de exemplo).';
  }

  let best = null;
  let bestScore = 0;
  for (const entry of FAQ_ENTRIES) {
    let score = 0;
    for (const kw of entry.keywords) {
      if (norm.includes(normalizeText(kw))) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      best = entry;
    }
  }

  if (best && bestScore > 0) return best.answer;

  const looksAboutLumen = LUMEN_HINT_WORDS.some((w) => norm.includes(normalizeText(w)));
  if (!looksAboutLumen) {
    return 'Este chat é exclusivo para tirar dúvidas sobre funcionalidades, atalhos e uso do **Lumen**. Para outras tarefas, use o assistente na aba do seu espaço ou seu agente conectado.';
  }

  return 'Posso ajudar com **abas temporárias**, **pastas de exemplo**, **flashcards e quizzes**, **atalhos**, **leitores/editores (PDF, Word, PowerPoint)** e **conexão com agentes**. Pergunte sobre qualquer um desses tópicos!';
}

async function askLumenHelp({ question, history = [], ai, settings = {} }) {
  const q = String(question || '').trim();
  if (!q) return { answer: answerOfflineHelp(''), source: 'offline' };

  const providerPref = settings.aiProvider || 'auto';
  const status = ai?.status ? ai.status(providerPref) : { available: false };
  if (!status.available || typeof ai?.generate !== 'function') {
    return { answer: answerOfflineHelp(q), source: 'offline' };
  }

  const tmpFile = path.join(os.tmpdir(), `lumen-help-kb-${process.pid}.md`);
  try {
    fs.writeFileSync(tmpFile, LUMEN_HELP_KNOWLEDGE, 'utf8');
    const recent = Array.isArray(history)
      ? history.slice(-6).map((m) => `${m.role === 'user' ? 'Usuário' : 'Ajuda'}: ${String(m.text || '').slice(0, 400)}`).join('\n')
      : '';
    const prompt = [
      'Você é o Assistente de Ajuda oficial do aplicativo Lumen.',
      'REGRA ESTRITA DE ESCOPO: responda APENAS dúvidas sobre funcionalidades, atalhos, configurações e uso do Lumen, em português do Brasil, de forma clara e concisa (2 a 5 linhas).',
      'Se o usuário pedir qualquer coisa que NÃO seja uma dúvida sobre o aplicativo Lumen (por exemplo: escrever código, resolver exercícios, traduzir textos, resumir matérias, responder curiosidades gerais), recuse educadamente em 1 frase dizendo que este chat responde apenas dúvidas sobre o Lumen.',
      recent ? `\nHistórico recente:\n${recent}` : '',
      `\nPergunta atual do usuário: ${q}`,
    ].join('\n');

    const model = status.provider === 'opencode' ? (settings.opencodeModel || '') : (settings.aiModel || 'fast');
    const res = await ai.generate({
      kind: 'ask',
      ask: prompt,
      absPath: tmpFile,
      provider: status.provider,
      model,
    });
    const text = String(res?.markdown || '').trim();
    if (text) return { answer: text, source: 'ai' };
  } catch {
    // Cai para o FAQ offline se o CLI não estiver autenticado ou falhar.
  } finally {
    try { fs.unlinkSync(tmpFile); } catch {}
  }

  return { answer: answerOfflineHelp(q), source: 'offline' };
}

module.exports = { LUMEN_HELP_KNOWLEDGE, answerOfflineHelp, askLumenHelp };
