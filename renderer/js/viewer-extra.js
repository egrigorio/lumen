// Visualizadores adicionais: conteúdo de arquivos .zip e conjuntos de estudo em JSON (flashcards/quiz).
import { h, clear, ico, emptyState, baseName, esc } from './dom.js';
import { state, subject, subjectOf } from './state.js';
import { openFile, openView } from './router.js';
import { kindOf, formatBytes } from './lib/filetypes.js';
import { renderNotebook } from './lib/ipynb.js';
import { renderMarkdown, highlight, sanitize } from './md.js';
import { parseStudySet } from './studyfiles.js';

const api = window.lumen;

const zipUrl = (path, entry) => `lumen://zip/${path.split('/').map(encodeURIComponent).join('/')}?entry=${encodeURIComponent(entry)}`;

// ---------- ZIP ----------
export async function zipView(body, path) {
  body.classList.add('flush');
  const { entries, truncated } = await api.zip.list(path);
  const files = entries.filter((e) => !e.dir);
  const list = h('div', { class: 'zip-list', role: 'tree', 'aria-label': 'Conteúdo do zip' });
  const preview = h('div', { class: 'zip-preview' });
  const total = files.reduce((n, e) => n + e.size, 0);
  let selected = null;

  const show = async (entry) => {
    selected = entry.name;
    for (const row of list.querySelectorAll('.zip-row')) row.classList.toggle('active', row.dataset.name === entry.name);
    clear(preview);
    const name = baseName(entry.name);
    const { kind, lang } = kindOf(name);
    const head = h('div', { class: 'zip-preview-head' }, ico(kindOf(name).icon, 14), h('strong', null, entry.name), h('span', { class: 'muted small' }, formatBytes(entry.size)));
    const content = h('div', { class: 'zip-preview-body' });
    preview.append(head, content);
    try {
      if (kind === 'image') content.append(h('div', { class: 'media-view' }, h('img', { src: zipUrl(path, entry.name), alt: name })));
      else if (kind === 'pdf') { content.classList.add('flush'); content.append(h('iframe', { class: 'viewer-frame', src: zipUrl(path, entry.name), title: name })); }
      else if (kind === 'video') content.append(h('div', { class: 'media-view' }, h('video', { src: zipUrl(path, entry.name), controls: true })));
      else if (kind === 'audio') content.append(h('div', { class: 'media-view' }, h('audio', { src: zipUrl(path, entry.name), controls: true })));
      else if (['markdown', 'code', 'text', 'notebook'].includes(kind) || entry.size < 256 * 1024) {
        const res = await api.zip.readText(path, entry.name);
        if (selected !== entry.name) return;
        // Conteúdo binário pequeno não é útil como texto.
        if (!['markdown', 'code', 'text', 'notebook'].includes(kind) && /[\u0000-\u0008]/.test(res.text.slice(0, 2000))) {
          content.append(emptyState(kindOf(name).icon, name, 'Este tipo de arquivo não tem pré-visualização. Extraia o zip para abri-lo.'));
        } else if (kind === 'markdown') content.append(h('article', { class: 'md preview', html: renderMarkdown(res.text) }));
        else if (kind === 'notebook') {
          let nb = null;
          try { nb = JSON.parse(res.text); } catch {}
          content.append(h('article', { class: 'md notebook', html: sanitize(renderNotebook(nb, { renderMarkdown: (src) => renderMarkdown(src), highlight })) }));
        } else {
          content.append(h('pre', { class: 'code-view' }, h('code', { class: 'hljs', html: lang || kind === 'code' ? highlight(res.text, lang) : esc(res.text) })),
            res.truncated && h('p', { class: 'muted center pad' }, 'Arquivo grande: mostrando apenas o início.'));
        }
      } else content.append(emptyState(kindOf(name).icon, name, 'Este tipo de arquivo não tem pré-visualização. Extraia o zip para abri-lo.'));
    } catch (err) {
      clear(content).append(emptyState('alert', 'Não foi possível abrir', err.message));
    }
  };

  // Pastas aparecem como cabeçalhos, mesmo quando o zip não as lista explicitamente.
  const seenDirs = new Set();
  for (const entry of files) {
    const parts = entry.name.split('/');
    for (let i = 1; i < parts.length; i++) {
      const dir = parts.slice(0, i).join('/');
      if (seenDirs.has(dir)) continue;
      seenDirs.add(dir);
      list.append(h('div', { class: 'zip-row dir', style: { paddingLeft: `${10 + (i - 1) * 14}px` } }, ico('folder', 14), h('span', { class: 'tree-name' }, parts[i - 1])));
    }
    const row = h('button', { class: 'zip-row', role: 'treeitem', title: entry.name, dataset: { name: entry.name },
      style: { paddingLeft: `${10 + (parts.length - 1) * 14}px` }, onClick: () => show(entry) },
    ico(kindOf(parts[parts.length - 1]).icon, 14), h('span', { class: 'tree-name' }, parts[parts.length - 1]), h('span', { class: 'muted small' }, formatBytes(entry.size)));
    list.append(row);
  }

  if (!files.length) {
    body.classList.remove('flush');
    body.append(emptyState('file-archive', 'Zip vazio', 'Este arquivo não contém nenhum arquivo.'));
    return;
  }
  preview.append(emptyState('file-archive', baseName(path), `${files.length} ${files.length === 1 ? 'arquivo' : 'arquivos'} · ${formatBytes(total)} descompactado. Escolha um arquivo à esquerda para visualizar.`,
    h('button', { class: 'btn', onClick: () => api.shell.open(path) }, 'Extrair com o Utilitário de Compactação')));
  body.append(h('div', { class: 'zip-view' },
    h('div', { class: 'zip-side' }, list, truncated && h('p', { class: 'muted small pad' }, 'Zip muito grande: lista parcial.')), preview));
  const first = files.find((e) => /readme/i.test(baseName(e.name)));
  if (first) show(first);
}

// ---------- Conjuntos de estudo (JSON) ----------
export async function studySetView(body, path, kind) {
  const { text } = await api.vault.readText(path);
  const set = parseStudySet(kind, text);
  const sid = subjectOf(path);
  const page = h('div', { class: 'page narrow set-view' });
  body.append(page);
  if (!set.ok) {
    page.append(h('div', { class: 'notice error' }, ico('alert', 16), h('div', null,
      h('strong', null, 'Este conjunto não pôde ser importado.'), set.errors.slice(0, 6).map((e) => h('p', null, e)))),
    h('pre', { class: 'code-view' }, h('code', { class: 'hljs', html: highlight(text.slice(0, 20000), 'json') })));
    return;
  }
  const isCards = kind === 'flashcards';
  const count = isCards ? set.cards.length : set.questions.length;
  const quiz = !isCards && state.data.quizzes.find((q) => q.file === path);
  const imported = isCards ? state.data.cards.filter((c) => c.file === path).length : Boolean(quiz);
  page.append(h('header', { class: 'set-head card', style: { '--subject': sid ? subject(sid).color : 'var(--accent)' } },
    h('span', { class: 'deck-emoji' }, ico(isCards ? 'cards' : 'quiz', 20)),
    h('div', { class: 'grow' }, h('h1', null, set.title),
      h('p', { class: 'muted' }, [`${count} ${isCards ? (count === 1 ? 'flashcard' : 'flashcards') : (count === 1 ? 'pergunta' : 'perguntas')}`, sid && subject(sid).name].filter(Boolean).join(' · ')),
      set.source && state.index.includes(set.source) && h('button', { class: 'link-row', onClick: () => openFile(set.source) }, ico('file-text', 13), h('span', null, `Baseado em ${set.source}`))),
    isCards
      ? h('button', { class: 'btn primary', disabled: !imported, onClick: () => openView('review', { file: path, cram: true }) }, ico('play', 13), 'Praticar')
      : h('button', { class: 'btn primary', disabled: !quiz, onClick: () => openView('quiz-run', { id: quiz.id }) }, ico('play', 13), 'Começar quiz')));
  if (!sid) page.append(h('div', { class: 'notice' }, ico('info', 16), h('p', null, 'Este arquivo está fora de uma cadeira; mova-o para a pasta de uma cadeira para ser importado.')));
  if (set.errors.length) page.append(h('div', { class: 'notice' }, ico('alert', 16), h('div', null, h('strong', null, `${set.errors.length} ${set.errors.length === 1 ? 'item ignorado' : 'itens ignorados'}`), set.errors.slice(0, 4).map((e) => h('p', { class: 'small' }, e)))));

  if (isCards) {
    page.append(h('div', { class: 'gen-list tall' }, set.cards.map((c) => h('div', { class: 'gen-card' }, h('div', { class: 'grow' },
      h('div', { class: 'gen-front md', html: renderMarkdown(c.front, { inline: true }) }),
      h('div', { class: 'gen-back md muted', html: renderMarkdown(c.back) }),
      c.topic && h('span', { class: 'pill' }, c.topic))))));
  } else {
    page.append(h('div', { class: 'gen-list tall' }, set.questions.map((q, i) => h('details', { class: 'gen-card set-question' },
      h('summary', null, h('span', { class: 'muted' }, `${i + 1}.`), h('span', { class: 'md grow', html: renderMarkdown(q.q, { inline: true }) }), q.topic && h('span', { class: 'pill' }, q.topic)),
      h('ol', { class: 'set-options' }, q.options.map((o, j) => h('li', { class: j === q.answer ? 'ok' : '' }, h('span', { class: 'md', html: renderMarkdown(o, { inline: true }) })))),
      q.explain && h('p', { class: 'muted small' }, q.explain)))),
    h('p', { class: 'muted small center' }, 'Clique numa pergunta para ver as opções e a resposta.'));
  }
}
