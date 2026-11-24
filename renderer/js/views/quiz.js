// Quizzes: lista por cadeira, prática gerada a partir dos flashcards e execução pergunta por pergunta.
import { h, clear, ico, toast, confirmDialog, emptyState, relativeTime, baseName, contextMenu } from '../dom.js';
import { state, on, subject, getSubjectIds, buildQuizFromCards, deleteQuiz, spaceCards, spaceQuizzes, recordQuizAnswer, recordQuizAttempt, levelInfo, shuffle } from '../state.js';
import { openView, openFile } from '../router.js';
import { renderMarkdown } from '../md.js';

// Quizzes locais (a partir de cartões) não são salvos; ficam aqui até serem executados.
const transient = new Map();

function lastAttempt(quizId) {
  const attempts = state.data.quizAttempts.filter((a) => a.quizId === quizId);
  return attempts.length ? { last: attempts[attempts.length - 1], count: attempts.length, best: Math.max(...attempts.map((a) => a.score / a.total)) } : null;
}

export function renderQuizList(container) {
  const page = h('div', { class: 'page' });
  container.append(page);
  const paint = () => {
    clear(page);
    const practiceable = getSubjectIds().filter((id) => spaceCards().filter((c) => c.subject === id && c.type === 'basic').length >= 4);
    page.append(h('header', { class: 'page-header' },
      h('div', null, h('h1', null, 'Quizzes'), h('p', { class: 'muted' }, 'Teste-se com perguntas de múltipla escolha no estilo de prova'))));

    if (practiceable.length) {
      page.append(h('div', { class: 'section-head' }, h('h2', null, 'Prática rápida'), h('span', { class: 'muted small' }, '10 perguntas a partir dos seus flashcards, com prioridade para os que mais erra')),
        h('div', { class: 'grid small' }, practiceable.map((id) => {
          const s = subject(id);
          return h('button', { class: 'card quick', style: { '--subject': s.color }, onClick: () => {
            const quiz = buildQuizFromCards(id, 10);
            if (!quiz) return toast('São precisos pelo menos 4 cartões.', { kind: 'error' });
            transient.set(quiz.id, quiz);
            openView('quiz-run', { id: quiz.id });
          } }, h('span', { class: 'deck-emoji' }, s.emoji), h('span', { class: 'quick-name' }, s.name), ico('play', 14));
        })));
    }

    page.append(h('div', { class: 'section-head' }, h('h2', null, 'Quizzes salvos')));
    const quizzes = spaceQuizzes();
    if (!quizzes.length) {
      page.append(emptyState('quiz', 'Nenhum quiz salvo',
        state.ai.available
          ? 'Abra um PDF de slides, uma prova antiga ou uma nota e escolha "Gerar quiz" no inspetor: o agy cria perguntas a partir do material.'
          : 'Com o Antigravity CLI (agy) instalado, o Lumen consegue gerar quizzes a partir dos seus materiais.'));
      return;
    }
    const list = h('div', { class: 'list' });
    for (const q of quizzes) {
      const s = subject(q.subject);
      const a = lastAttempt(q.id);
      const row = h('div', { class: 'list-row quiz-row', onContextmenu: (e) => contextMenu(e, [
        q.source && { label: 'Abrir material de origem', icon: 'file-text', run: () => openFile(q.source) },
        { label: 'Excluir quiz', icon: 'trash', danger: true, run: async () => {
          if (await confirmDialog({ title: `Excluir "${q.title}"?`, message: 'Os resultados anteriores continuam nas estatísticas.', confirmLabel: 'Excluir', danger: true })) deleteQuiz(q.id);
        } },
      ]) },
      h('span', { class: 'dot', style: { background: s.color } }),
      h('div', { class: 'quiz-row-main' }, h('strong', null, q.title),
        h('span', { class: 'muted small' }, `${s.name} · ${q.questions.length} perguntas${q.source ? ` · ${baseName(q.source)}` : ''}`)),
      a ? h('span', { class: `pill ${a.best >= 0.8 ? 'ok' : a.best < 0.5 ? 'warn' : ''}`, title: `${a.count} tentativa(s), última ${relativeTime(a.last.t)}` }, `Melhor ${Math.round(a.best * 100)}%`) : h('span', { class: 'pill' }, 'Novo'),
      h('button', { class: 'btn small primary', onClick: () => openView('quiz-run', { id: q.id }) }, a ? 'Repetir' : 'Começar'));
      list.append(row);
    }
    page.append(list);
  };
  paint();
  const off = on('change', (what) => { if (what === 'quizzes' || what === 'cards') paint(); });
  return () => off();
}

export function renderQuizRun(container, params) {
  const quiz = transient.get(params.id) || state.data.quizzes.find((q) => q.id === params.id);
  const root = h('div', { class: 'review quiz' });
  container.append(root);
  if (!quiz) {
    root.append(emptyState('quiz', 'Quiz não encontrado', '', h('button', { class: 'btn primary', onClick: () => openView('quiz') }, 'Voltar aos quizzes')));
    return () => {};
  }
  const s = subject(quiz.subject);
  // Embaralha perguntas e opções a cada tentativa para não decorar posições.
  const questions = shuffle(quiz.questions.map((q) => {
    const order = shuffle(q.options.map((_, i) => i));
    return { ...q, options: order.map((i) => q.options[i]), answer: order.indexOf(q.answer) };
  }));
  const answers = [];
  const startXp = levelInfo().xp;
  let index = 0;
  let picked = null;

  const finish = () => {
    const { score, total } = recordQuizAttempt(quiz, answers);
    clear(root);
    const pct = Math.round((score / total) * 100);
    const wrong = answers.filter((a) => !a.correct);
    const byTopic = new Map();
    for (const a of wrong) byTopic.set(a.topic, (byTopic.get(a.topic) || 0) + 1);
    root.append(h('div', { class: 'summary' },
      h('div', { class: `score-ring ${pct >= 80 ? 'ok' : pct < 50 ? 'bad' : ''}`, style: { '--pct': pct } }, h('span', null, `${pct}%`)),
      h('h1', null, pct >= 80 ? 'Excelente!' : pct >= 50 ? 'Bom trabalho' : 'Vale a pena revisar'),
      h('p', { class: 'muted' }, `${score} de ${total} certas · +${levelInfo().xp - startXp} XP`),
      byTopic.size > 0 && h('div', { class: 'card left' }, h('h3', null, 'Temas a reforçar'),
        h('div', { class: 'list flat' }, [...byTopic.entries()].sort((a, b) => b[1] - a[1]).map(([topic, n]) =>
          h('div', { class: 'list-row' }, ico('target', 14), h('span', { class: 'grow' }, topic), h('span', { class: 'pill warn' }, `${n} ${n === 1 ? 'erro' : 'erros'}`))))),
      wrong.length > 0 && h('details', { class: 'card left' }, h('summary', null, `Revisar as ${wrong.length} respostas erradas`),
        wrong.map((a) => h('div', { class: 'wrong-item' },
          h('div', { class: 'md', html: renderMarkdown(a.q) }),
          h('p', { class: 'bad' }, ico('x', 12), a.picked),
          h('p', { class: 'ok' }, ico('check', 12), a.right),
          a.explain && h('p', { class: 'muted small' }, a.explain)))),
      h('div', { class: 'row center' },
        quiz.source && h('button', { class: 'btn', onClick: () => openFile(quiz.source) }, 'Abrir material'),
        h('button', { class: 'btn', onClick: () => openView('quiz') }, 'Voltar'),
        h('button', { class: 'btn primary', onClick: () => openView('stats') }, 'Ver progresso'))));
  };

  const choose = (i) => {
    if (picked != null) return;
    picked = i;
    const q = questions[index];
    const correct = i === q.answer;
    answers.push({ topic: q.topic || quiz.title, correct, q: q.q, picked: q.options[i], right: q.options[q.answer], explain: q.explain });
    recordQuizAnswer(quiz, q, correct);
    paint();
  };
  const advance = () => { if (picked == null) return; picked = null; index++; if (index >= questions.length) finish(); else paint(); };

  const paint = () => {
    clear(root);
    const q = questions[index];
    root.append(
      h('div', { class: 'review-top' },
        h('button', { class: 'icon-btn', title: 'Sair do quiz', 'aria-label': 'Sair do quiz', onClick: () => openView('quiz') }, ico('x', 16)),
        h('div', { class: 'progress grow' }, h('span', { style: { width: `${(index / questions.length) * 100}%` } })),
        h('span', { class: 'muted small' }, `${index + 1} / ${questions.length}`)),
      h('div', { class: 'flash', style: { '--subject': s.color } },
        h('div', { class: 'flash-meta' }, h('span', { class: 'pill subject' }, `${s.emoji} ${s.name}`), q.topic && h('span', { class: 'pill' }, q.topic)),
        h('div', { class: 'flash-front md', html: renderMarkdown(q.q) }),
        h('div', { class: 'quiz-options' }, q.options.map((opt, i) => {
          let cls = '';
          if (picked != null) cls = i === q.answer ? 'correct' : i === picked ? 'wrong' : 'dim';
          return h('button', { class: `quiz-option ${cls}`, disabled: picked != null, onClick: () => choose(i) },
            h('kbd', null, i + 1), h('span', { class: 'md', html: renderMarkdown(opt, { inline: true }) }),
            picked != null && i === q.answer && ico('check', 15), picked === i && i !== q.answer && ico('x', 15));
        })),
        picked != null && q.explain && h('div', { class: `notice ${picked === q.answer ? 'ok' : ''}` }, ico('info', 15), h('div', { class: 'md', html: renderMarkdown(q.explain) }))),
      h('div', { class: 'grade-bar' }, picked != null && h('button', { class: 'btn primary large', onClick: advance },
        index + 1 >= questions.length ? 'Ver resultado' : 'Próxima', h('kbd', null, '↩'))));
  };

  const onKey = (e) => {
    if (document.querySelector('.modal') || e.metaKey || e.ctrlKey || e.altKey || index >= questions.length) return;
    const n = Number(e.key);
    if (picked == null && n >= 1 && n <= questions[index].options.length) { e.preventDefault(); choose(n - 1); }
    else if (picked != null && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); advance(); }
  };
  document.addEventListener('keydown', onKey);
  paint();
  return () => { document.removeEventListener('keydown', onKey); if (quiz.transient) transient.delete(quiz.id); };
}
