// Assistente de Ajuda exclusivo para dúvidas sobre funcionalidades, atalhos e uso do Lumen.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const LUMEN_HELP_KNOWLEDGE = `# Lumen Quick Guide

- **Spaces and Modes**: On the Home screen, you organize folders by mode (**Study** or **Work**). Example folders can be removed via the ⋯ menu → "Remove from Lumen".
- **Temporary and pinned tabs**: A single click in the sidebar opens a file in a temporary tab (italic title). Double-clicking in the sidebar, double-clicking the tab, or editing the file pins the tab.
- **Main shortcuts**:
  - \`⌘P\` / \`⌘K\` (Windows: \`Ctrl+P\` / \`Ctrl+K\`): quick open / search files and commands.
  - \`⌘\\\` (Windows: \`Ctrl+\\\`): show or hide the sidebar.
  - \`⌘,\` (Windows: \`Ctrl+,\`): open Settings.
  - \`⌥⌘I\` (Windows: \`Ctrl+Alt+I\`): show or hide the side inspector.
  - \`⌘F\`: search within the open document.
  - \`⌥\` + click (or drag a tab to the right): open two files side by side.
- **Readers and Editors**: Supports PDF (thumbnails, zoom, and bookmarks), Markdown (\`[[wikilinks]]\`, KaTeX, code blocks), \`.ipynb\` notebooks, \`.zip\`, as well as editing \`.docx\` and \`.pptx\` (always asking for confirmation before modifying the original file).
- **Active study (Study mode)**: Flashcards with spaced repetition (SRS), multiple-choice quizzes, weak spots, XP, and daily streak.
- **Connect external agent**: In *AI Agent* (or during onboarding), you can install the Lumen MCP server with 1 click for Claude Code, Claude Desktop, Cursor, Windsurf, Antigravity, VS Code, and OpenCode, as well as copy the app context.
- **Privacy**: Everything is saved locally on your computer (\`lumen-data.json\`); nothing is sent to the cloud without your explicit action.`;

const FAQ_ENTRIES = [
  {
    keywords: ['tab', 'tabs', 'temporary', 'preview', 'pin', 'italic', 'clutter'],
    answer: 'A **single click** in the sidebar opens the file in a **temporary tab** (*italic* title) that gets replaced when you click another file. To **pin** the tab, **double-click** the file in the sidebar, **double-click** the tab itself at the top, or start editing the file.',
  },
  {
    keywords: ['example', 'examples', 'delete', 'remove', 'folder', 'space', 'spaces'],
    answer: 'Example folders are there to help you explore Lumen features. To remove them from the Home screen, click the **⋯** button on the card (or right-click) and choose **Remove from Lumen**. Your data and other spaces are not affected.',
  },
  {
    keywords: ['flashcard', 'flashcards', 'review', 'srs', 'repetition', 'spaced', 'quiz', 'quizzes', 'card', 'cards'],
    answer: 'In **Study** mode, you can review **Flashcards** with spaced repetition (SRS) and take **Quizzes**. Lumen automatically imports `.flashcards.json` and `.quiz.json` files placed in each course\'s `lumen/` subfolder, as well as flashcards written directly in Markdown notes.',
  },
  {
    keywords: ['shortcut', 'shortcuts', 'keyboard', 'cmd', 'ctrl', 'search', 'find', 'split', 'side'],
    answer: 'Main Lumen shortcuts:\n- **⌘P** (Windows: **Ctrl+P**): quick search for files and commands\n- **⌘\\** (Windows: **Ctrl+\\**): toggle sidebar\n- **⌘,** (Windows: **Ctrl+,**): open Settings\n- **⌘F** (Windows: **Ctrl+F**): search in the open document\n- **⌥ + click** (Windows: **Alt + click**): open file side by side',
  },
  {
    keywords: ['agent', 'mcp', 'claude', 'cursor', 'opencode', 'windsurf', 'antigravity', 'vscode'],
    answer: 'In the **AI Agent** tab (or step 3 of onboarding), pick your favorite agent and click **Connect agent** to install the Lumen bridge automatically. Then use **Copy instructions** and paste them into your first conversation with the agent.',
  },
  {
    keywords: ['pdf', 'docx', 'word', 'pptx', 'powerpoint', 'markdown', 'edit', 'original'],
    answer: 'Lumen reads PDFs (with thumbnails and bookmarks), Markdown (`[[wikilinks]]` and LaTeX formulas), `.ipynb`, `.zip`, and edits `.docx` and `.pptx`. Before editing a `.docx` or `.pptx` for the first time, the app asks whether you want to **edit the original** or **edit a copy**.',
  },
  {
    keywords: ['data', 'privacy', 'local', 'cloud', 'where', 'saved', 'backup'],
    answer: 'Your files never leave your computer on their own: notes, flashcards, progress, and settings are saved locally in `lumen-data.json`. The app only sends content to AI when you request generation or use the assistant.',
  },
];

const LUMEN_HINT_WORDS = [
  'lumen', 'app', 'application', 'tab', 'tabs', 'folder', 'folders', 'space', 'spaces', 'mode', 'study', 'work',
  'flashcard', 'flashcards', 'quiz', 'quizzes', 'review', 'pdf', 'docx', 'pptx', 'markdown', 'shortcut',
  'setting', 'settings', 'agent', 'mcp', 'example', 'onboarding',
  'inspector', 'sidebar', 'theme', 'dark', 'light', 'font', 'data', 'privacy', 'course', 'courses', 'how',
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
    return 'Type your question about Lumen (for example: temporary tabs, shortcuts, flashcards, or example folders).';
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
    return 'This chat is exclusively for questions about **Lumen** features, shortcuts, and usage. For other tasks, use the assistant in your space tab or your connected agent.';
  }

  return 'I can help with **temporary tabs**, **example folders**, **flashcards and quizzes**, **shortcuts**, **readers/editors (PDF, Word, PowerPoint)**, and **connecting agents**. Ask about any of these topics!';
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
      ? history.slice(-6).map((m) => `${m.role === 'user' ? 'User' : 'Help'}: ${String(m.text || '').slice(0, 400)}`).join('\n')
      : '';
    const prompt = [
      'You are the official Help Assistant for the Lumen app.',
      'STRICT SCOPE RULE: answer ONLY questions about Lumen features, shortcuts, settings, and usage, in English, clearly and concisely (2 to 5 lines).',
      'If the user asks for anything that is NOT a question about the Lumen app (for example: writing code, solving exercises, translating text, summarizing study material, answering general trivia), politely decline in 1 sentence saying this chat only answers questions about Lumen.',
      recent ? `\nRecent history:\n${recent}` : '',
      `\nCurrent user question: ${q}`,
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
