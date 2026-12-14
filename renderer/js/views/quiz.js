// Quizzes: modal adaptativo "Criar Quiz", Mapa de Tópicos por cadeira, prática rápida, lista de quizzes e revisão pós-quiz estilo NetAcad.
import { h, clear, ico, toast, modal, segmented, uid, confirmDialog, emptyState, relativeTime, baseName, contextMenu } from '../dom.js';
import {
  state, on, subject, getSubjectIds, buildQuizFromCards, addQuiz, deleteQuiz,
  spaceCards, spaceQuizzes, recordQuizAnswer, recordQuizAttempt, levelInfo, shuffle,
  getSubjectIndexCache, refreshSubjectIndex, topicStatsForSubject, updateSettings,
} from '../state.js';
import { openView, openFile } from '../router.js';
import { renderMarkdown } from '../md.js';
import { openAgyAuthModal, isAuthRequiredError } from './agy-auth-modal.js';
import { recommendedWeakTopics, buildTopicMapRows, buildRetryWrongQuiz } from '../lib/quiz-metrics.js';

const api = window.lumen;

// Quizzes locais (a partir de cartões ou revisão de erros) não são salvos; ficam aqui até serem executados.
const transient = new Map();

function lastAttempt(quizId) {
  const attempts = state.data.quizAttempts.filter((a) => a.quizId === quizId);
  return attempts.length ? { last: attempts[attempts.length - 1], count: attempts.length, best: Math.max(...attempts.map((a) => a.score / a.total)) } : null;
}

// ---------- Modal "Criar Quiz" Adaptativo ----------
export function openCreateQuizModal({ subjectId = null, topics: initialTopics = [] } = {}) {
  const subjectIds = getSubjectIds();
  if (!subjectIds.length) {
    toast('Add at least one course to your study space before creating a quiz.', { kind: 'info' });
    return null;
  }

  let selectedSubject = (subjectId && subjectIds.includes(subjectId)) ? subjectId : subjectIds[0];
  let scope = Array.isArray(initialTopics) && initialTopics.length ? 'topics' : 'all';
  let chosenTopics = new Set((Array.isArray(initialTopics) ? initialTopics : []).map((t) => String(t)));
  let useExams = false;
  let examStyle = 'style'; // 'exact' | 'style'
  let countVal = 10;
  let languageVal = '';
  let extraFocus = '';
  let indexData = getSubjectIndexCache(selectedSubject);
  let loadingIndex = false;
  let jobId = null;

  const providerLabel = state.ai.provider === 'opencode' ? 'OpenCode' : state.ai.provider === 'claude' ? 'Claude' : 'Antigravity';
  const body = h('div', { class: 'gen quiz-create-body' });
  const footer = h('div', { class: 'row end' });
  const m = modal({
    title: 'Create Quiz',
    width: 580,
    body,
    footer,
    onClose: () => { if (jobId) api.ai.cancel(jobId); },
  });

  const loadSubjectIndex = async (sid, { force = false } = {}) => {
    loadingIndex = true;
    indexData = getSubjectIndexCache(sid);
    paintForm();
    try {
      const fresh = await refreshSubjectIndex(sid, { force });
      if (selectedSubject === sid && m.el.isConnected) {
        indexData = fresh;
        if (!indexData.hasExams) useExams = false;
      }
    } catch {} finally {
      if (selectedSubject === sid && m.el.isConnected) {
        loadingIndex = false;
        paintForm();
      }
    }
  };

  const runGenerate = async () => {
    if (!state.ai.available) {
      toast('No AI agent connected. Configure Claude, Antigravity, or OpenCode in Settings.', { kind: 'error' });
      return;
    }
    if (!state.data.settings.aiConsent) {
      const remember = h('input', { type: 'checkbox' });
      clear(body).append(h('div', { class: 'notice' }, ico('info', 16),
        h('div', null,
          h('p', null, `Selected course materials will be sent to the AI provider (${providerLabel}) to generate the quiz.`),
          h('label', { class: 'check' }, remember, 'Do not ask again'))));
      clear(footer).append(
        h('button', { type: 'button', class: 'btn', onClick: paintForm }, 'Back'),
        h('button', {
          type: 'button',
          class: 'btn primary',
          onClick: () => {
            if (remember.checked) updateSettings({ aiConsent: true });
            executeGenerate();
          },
        }, 'Continue'));
      return;
    }
    executeGenerate();
  };

  const executeGenerate = async () => {
    jobId = uid();
    const activeTopics = scope === 'topics' ? [...chosenTopics] : [];
    const examMode = (indexData.hasExams && useExams) ? examStyle : 'none';
    clear(body).append(h('div', { class: 'gen-wait' },
      h('div', { class: 'spinner' }),
      h('p', null, `${providerLabel} is analyzing ${subject(selectedSubject).name} and preparing ${countVal} questions…`),
      h('p', { class: 'muted small' }, activeTopics.length
        ? `Focusing on topics: ${activeTopics.join(', ')}`
        : 'Using course materials.')));
    clear(footer).append(h('button', { type: 'button', class: 'btn', onClick: () => m.close() }, 'Cancel'));

    try {
      const res = await api.ai.generate({
        id: jobId,
        kind: 'quiz',
        subjectId: selectedSubject,
        topics: activeTopics,
        examMode,
        examFiles: indexData.examFiles || [],
        count: Number(countVal),
        language: languageVal,
        focus: extraFocus.trim(),
      });
      jobId = null;
      if (!m.el.isConnected) return;
      const defaultTitle = activeTopics.length === 1
        ? `${subject(selectedSubject).name} · ${activeTopics[0]}`
        : `Quiz · ${subject(selectedSubject).name}`;
      const quiz = addQuiz({
        title: res.title || defaultTitle,
        subjectId: selectedSubject,
        source: null,
        questions: res.questions,
      });
      clear(body).append(h('div', { class: 'gen-wait' },
        ico('check', 30, 'ok'),
        h('p', null, h('strong', null, quiz.title)),
        h('p', { class: 'muted' }, `${quiz.questions.length} ${quiz.questions.length === 1 ? 'question' : 'questions'} saved to Quizzes.`)));
      clear(footer).append(
        h('button', { type: 'button', class: 'btn', onClick: () => m.close() }, 'Later'),
        h('button', {
          type: 'button',
          class: 'btn primary',
          onClick: () => { m.close(); openView('quiz-run', { id: quiz.id }); },
        }, 'Start quiz'));
    } catch (err) {
      jobId = null;
      if (!m.el.isConnected) return;
      if (isAuthRequiredError(err) && state.ai.provider === 'agy') {
        const connect = () => openAgyAuthModal({ onSuccess: () => { if (m.el.isConnected) executeGenerate(); } });
        clear(body).append(h('div', { class: 'notice' }, ico('lock', 16), h('div', null,
          h('strong', null, 'Connect Antigravity to continue'),
          h('p', { class: 'muted small' }, 'Sign in with your Google account or enter an API key to generate the quiz.'))));
        clear(footer).append(
          h('button', { type: 'button', class: 'btn', onClick: () => m.close() }, 'Close'),
          h('button', { type: 'button', class: 'btn primary', onClick: connect }, 'Connect Antigravity'));
        connect();
      } else {
        clear(body).append(h('div', { class: 'notice error' }, ico('alert', 16), h('p', null, err.message || 'Failed to generate quiz.')));
        clear(footer).append(
          h('button', { type: 'button', class: 'btn', onClick: () => m.close() }, 'Close'),
          h('button', { type: 'button', class: 'btn primary', onClick: paintForm }, 'Try again'));
      }
    }
  };

  function paintForm() {
    if (!m.el.isConnected) return;
    const statsMap = topicStatsForSubject(selectedSubject);
    const weakList = recommendedWeakTopics(statsMap, { threshold: 0.75, limit: 3 });

    // Combina tópicos do índice + tópicos já praticados para os chips.
    const topicPool = [];
    const seen = new Set();
    for (const t of [...(indexData.topics || []), ...[...statsMap.values()].map((x) => x.topic), ...chosenTopics]) {
      const k = String(t || '').trim().toLowerCase();
      if (!k || seen.has(k)) continue;
      seen.add(k);
      topicPool.push(String(t).trim());
    }

    const subjSelect = h('select', {
      class: 'select',
      onChange: (e) => {
        selectedSubject = e.target.value;
        chosenTopics = new Set();
        scope = 'all';
        useExams = false;
        loadSubjectIndex(selectedSubject);
      },
    }, subjectIds.map((id) => {
      const s = subject(id);
      return h('option', { value: id, selected: id === selectedSubject }, `${s.emoji} ${s.name}`);
    }));

    const scopeSeg = segmented(
      [
        { value: 'all', label: 'Entire course' },
        { value: 'topics', label: 'Specific topics' },
      ],
      scope,
      (v) => { scope = v; paintForm(); },
    );

    const topicsBlock = scope === 'topics'
      ? h('div', { class: 'quiz-topics-panel' },
        topicPool.length
          ? [
            h('div', { class: 'quiz-topics-bar' },
              h('span', { class: 'muted small' }, `${chosenTopics.size} ${chosenTopics.size === 1 ? 'topic selected' : 'topics selected'}`),
              h('div', { class: 'row' },
                h('button', {
                  type: 'button',
                  class: 'btn ghost small',
                  disabled: loadingIndex,
                  title: 'Re-synthesize course topics',
                  onClick: () => loadSubjectIndex(selectedSubject, { force: true }),
                }, ico('refresh', 12), loadingIndex ? 'Updating…' : 'Refresh topics'),
                h('button', {
                  type: 'button',
                  class: 'btn ghost small',
                  onClick: () => { chosenTopics = new Set(topicPool); paintForm(); },
                }, 'Select all'),
                h('button', {
                  type: 'button',
                  class: 'btn ghost small',
                  onClick: () => { chosenTopics.clear(); paintForm(); },
                }, 'Clear'))),
            h('div', { class: 'quiz-topic-chips' }, topicPool.map((topic) => {
              const active = chosenTopics.has(topic);
              return h('button', {
                type: 'button',
                class: `chip selectable ${active ? 'is-selected' : ''}`,
                'aria-pressed': String(active),
                onClick: () => {
                  if (chosenTopics.has(topic)) chosenTopics.delete(topic);
                  else chosenTopics.add(topic);
                  paintForm();
                },
              }, topic);
            })),
          ]
          : h('p', { class: 'muted small' }, loadingIndex
            ? 'Analyzing course materials…'
            : 'No topics extracted yet — the quiz will use all course materials.'))
      : '';

    const recBanner = weakList.length
      ? h('div', { class: 'quiz-rec-banner' },
        ico('target', 15),
        h('div', { class: 'quiz-rec-text' },
          'Recommended to reinforce: ',
          ...weakList.flatMap((w, i) => [
            i > 0 ? ', ' : '',
            h('strong', null, `${w.topic} (${w.pct}%)`),
          ])),
        h('button', {
          type: 'button',
          class: 'btn small',
          onClick: () => {
            scope = 'topics';
            chosenTopics = new Set(weakList.map((w) => w.topic));
            paintForm();
          },
        }, 'Apply suggestion'))
      : '';

    const examsBlock = indexData.hasExams
      ? h('div', { class: 'quiz-exams-box' },
        h('div', { class: 'quiz-exams-head' },
          h('span', { class: 'quiz-exams-title' }, ico('file-text', 14), h('strong', null, 'Past exams')),
          segmented(
            [
              { value: 'none', label: 'Do not use exams' },
              { value: 'use', label: 'Base on past exams' },
            ],
            useExams ? 'use' : 'none',
            (v) => { useExams = v === 'use'; paintForm(); },
          )),
        useExams && h('div', { class: 'quiz-exam-modes', role: 'radiogroup', 'aria-label': 'Exam usage mode' },
          [
            {
              id: 'exact',
              title: 'Exact exam questions',
              desc: 'Includes questions exactly as written in past exams.',
            },
            {
              id: 'style',
              title: 'New questions in exam style',
              desc: 'Generates new questions matching the format and difficulty of past exams.',
            },
          ].map((opt) => {
            const active = examStyle === opt.id;
            return h('button', {
              type: 'button',
              role: 'radio',
              'aria-checked': String(active),
              class: `quiz-exam-mode ${active ? 'is-selected' : ''}`,
              onClick: () => { examStyle = opt.id; paintForm(); },
            },
            h('strong', null, opt.title),
            h('span', { class: 'muted small' }, opt.desc));
          })))
      : '';

    const countSelect = h('select', {
      class: 'select',
      onChange: (e) => { countVal = Number(e.target.value); },
    }, [5, 10, 15, 20].map((n) => h('option', { value: n, selected: n === countVal }, `${n} questions`)));

    const langSelect = h('select', {
      class: 'select',
      onChange: (e) => { languageVal = e.target.value; },
    }, [
      { value: '', label: 'Material language' },
      { value: 'português', label: 'Portuguese' },
      { value: 'inglês', label: 'English' },
    ].map((o) => h('option', { value: o.value, selected: o.value === languageVal }, o.label)));

    const extraInput = h('input', {
      class: 'input',
      value: extraFocus,
      placeholder: 'e.g. focus on /26 subnet calculations',
      onInput: (e) => { extraFocus = e.target.value; },
    });

    clear(body).append(
      h('label', { class: 'field' }, h('span', null, 'Course'), subjSelect),
      h('div', { class: 'field' }, h('span', null, 'Scope'), scopeSeg),
      topicsBlock,
      recBanner,
      examsBlock,
      h('div', { class: 'row gap' },
        h('label', { class: 'field grow' }, h('span', null, 'Count'), countSelect),
        h('label', { class: 'field grow' }, h('span', null, 'Language'), langSelect)),
      h('label', { class: 'field' }, h('span', null, 'Extra instructions (optional)'), extraInput),
    );

    clear(footer).append(
      h('button', { type: 'button', class: 'btn', onClick: () => m.close() }, 'Cancel'),
      h('button', {
        type: 'button',
        class: 'btn primary',
        disabled: !state.ai.available,
        title: state.ai.available ? `Generate with ${providerLabel}` : 'Connect an AI provider in Settings',
        onClick: runGenerate,
      }, ico('sparkles', 13), 'Generate quiz'),
    );
  }

  loadSubjectIndex(selectedSubject);
  return m;
}

// ---------- Lista de Quizzes + Mapa de Tópicos ----------
export function renderQuizList(container) {
  const page = h('div', { class: 'page' });
  container.append(page);

  let mapSubjectId = getSubjectIds()[0] || null;
  let refreshingTopics = false;
  const indexedThisVisit = new Set();

  const ensureMapIndexed = (sid, { force = false } = {}) => {
    if (!sid || (!force && indexedThisVisit.has(sid))) return;
    indexedThisVisit.add(sid);
    if (force) {
      refreshingTopics = true;
      paint();
    }
    refreshSubjectIndex(sid, { force })
      .catch(() => {})
      .finally(() => {
        if (force) refreshingTopics = false;
        if (page.isConnected) paint();
      });
  };

  const paint = () => {
    clear(page);
    const allSubjects = getSubjectIds();
    if (!allSubjects.includes(mapSubjectId)) mapSubjectId = allSubjects[0] || null;
    if (mapSubjectId) ensureMapIndexed(mapSubjectId);

    const practiceable = allSubjects.filter((id) => spaceCards().filter((c) => c.subject === id && c.type === 'basic').length >= 4);

    page.append(h('header', { class: 'page-header' },
      h('div', null, h('h1', null, 'Quizzes'), h('p', { class: 'muted' }, 'Test yourself with exam-style multiple-choice questions')),
      allSubjects.length > 0 && h('button', {
        type: 'button',
        class: 'btn primary',
        onClick: () => openCreateQuizModal({ subjectId: mapSubjectId }),
      }, ico('plus', 14), 'Create Quiz')));

    if (practiceable.length) {
      page.append(h('div', { class: 'section-head' }, h('h2', null, 'Quick practice'), h('span', { class: 'muted small' }, '10 questions from your flashcards, prioritizing the ones you miss most')),
        h('div', { class: 'grid small' }, practiceable.map((id) => {
          const s = subject(id);
          return h('button', { class: 'card quick', style: { '--subject': s.color }, onClick: () => {
            const quiz = buildQuizFromCards(id, 10);
            if (!quiz) return toast('At least 4 cards are required.', { kind: 'error' });
            transient.set(quiz.id, quiz);
            openView('quiz-run', { id: quiz.id });
          } }, h('span', { class: 'deck-emoji' }, s.emoji), h('span', { class: 'quick-name' }, s.name), ico('play', 14));
        })));
    }

    // Mapa de Tópicos e Desempenho da Cadeira
    if (allSubjects.length && mapSubjectId) {
      const idxCache = getSubjectIndexCache(mapSubjectId);
      const statsMap = topicStatsForSubject(mapSubjectId);
      const rows = buildTopicMapRows({ topics: idxCache.topics || [], topicStats: statsMap });

      const switcher = allSubjects.length <= 1
        ? ''
        : allSubjects.length <= 4
          ? segmented(
            allSubjects.map((id) => ({ value: id, label: subject(id).name })),
            mapSubjectId,
            (v) => { mapSubjectId = v; ensureMapIndexed(v); paint(); },
          )
          : h('select', {
            class: 'select small',
            'aria-label': 'Topic map course',
            onChange: (e) => { mapSubjectId = e.target.value; ensureMapIndexed(mapSubjectId); paint(); },
          }, allSubjects.map((id) => h('option', { value: id, selected: id === mapSubjectId }, subject(id).name)));

      const mapSection = h('section', { class: 'topic-map' },
        h('div', { class: 'section-head topic-map-head' },
          h('h2', null, 'Topic map'),
          h('div', { class: 'row', style: { gap: '8px', alignItems: 'center' } },
            h('button', {
              type: 'button',
              class: 'btn ghost small',
              disabled: refreshingTopics,
              title: 'Re-synthesize topics for this course',
              onClick: () => ensureMapIndexed(mapSubjectId, { force: true }),
            }, ico('refresh', 12), refreshingTopics ? 'Updating…' : 'Refresh topics'),
            switcher)));

      if (rows.length) {
        mapSection.append(h('div', { class: 'list topic-map-list' }, rows.map((row) => h('div', { class: 'list-row topic-map-row' },
          h('div', { class: 'topic-map-main' },
            h('strong', null, row.topic),
            h('span', { class: 'muted small' }, row.total > 0 ? `${row.correct}/${row.total} correct` : 'Not practiced yet')),
          h('div', { class: 'topic-bar-wrap', 'aria-hidden': 'true' },
            h('span', { class: 'topic-bar', style: { width: `${row.total > 0 ? Math.max(row.meta.pct, 6) : 0}%`, background: row.meta.barColor } })),
          h('span', { class: `pill ${row.meta.pillClass}` }, row.meta.label),
          h('button', {
            type: 'button',
            class: 'btn small',
            onClick: () => openCreateQuizModal({ subjectId: mapSubjectId, topics: [row.topic] }),
          }, 'Practice')))));
      } else {
        mapSection.append(h('p', { class: 'muted small' }, 'No topics indexed in this course yet. Add notes or click "+ Create Quiz".'));
      }
      page.append(mapSection);
    }

    page.append(h('div', { class: 'section-head' }, h('h2', null, 'Saved quizzes')));
    const quizzes = spaceQuizzes();
    if (!quizzes.length) {
      page.append(emptyState('quiz', 'No saved quizzes',
        state.ai.available
          ? 'Click "+ Create Quiz" above or open a material and choose "Generate quiz" in the inspector.'
          : 'Connect Claude, Antigravity, or the default agent (OpenCode) in Settings to generate quizzes.'));
      return;
    }
    const list = h('div', { class: 'list' });
    for (const q of quizzes) {
      const s = subject(q.subject);
      const a = lastAttempt(q.id);
      const row = h('div', { class: 'list-row quiz-row', onContextmenu: (e) => contextMenu(e, [
        q.source && { label: 'Open source material', icon: 'file-text', run: () => openFile(q.source) },
        { label: 'Delete quiz', icon: 'trash', danger: true, run: async () => {
          if (await confirmDialog({ title: `Delete "${q.title}"?`, message: 'Previous results will remain in your stats.', confirmLabel: 'Delete', danger: true })) deleteQuiz(q.id);
        } },
      ]) },
      h('span', { class: 'dot', style: { background: s.color } }),
      h('div', { class: 'quiz-row-main' }, h('strong', null, q.title),
        h('span', { class: 'muted small' }, `${s.name} · ${q.questions.length} ${q.questions.length === 1 ? 'question' : 'questions'}${q.source ? ` · ${baseName(q.source)}` : ''}`)),
      a ? h('span', { class: `pill ${a.best >= 0.8 ? 'ok' : a.best < 0.5 ? 'warn' : ''}`, title: `${a.count} ${a.count === 1 ? 'attempt' : 'attempts'}, last ${relativeTime(a.last.t)}` }, `Best ${Math.round(a.best * 100)}%`) : h('span', { class: 'pill' }, 'New'),
      h('button', { class: 'btn small primary', onClick: () => openView('quiz-run', { id: q.id }) }, a ? 'Retake' : 'Start'));
      list.append(row);
    }
    page.append(list);
  };
  paint();
  const off = on('change', (what) => { if (what === 'quizzes' || what === 'cards' || what === 'quiz') paint(); });
  return () => off();
}

// ---------- Execução do Quiz + Revisão Pós-Quiz (Estilo NetAcad) ----------
export function renderQuizRun(container, params) {
  const quiz = transient.get(params.id) || state.data.quizzes.find((q) => q.id === params.id);
  const root = h('div', { class: 'review quiz' });
  container.append(root);
  if (!quiz) {
    root.append(emptyState('quiz', 'Quiz not found', '', h('button', { class: 'btn primary', onClick: () => openView('quiz') }, 'Back to quizzes')));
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
    const pct = Math.round((score / total) * 100);
    const wrong = answers.filter((a) => !a.correct);
    const rightCount = answers.length - wrong.length;

    // Agregação por tópico nesta tentativa para "Temas a reforçar"
    const byTopic = new Map();
    for (const a of answers) {
      const rec = byTopic.get(a.topic) || { correct: 0, total: 0 };
      rec.total += 1;
      if (a.correct) rec.correct += 1;
      byTopic.set(a.topic, rec);
    }
    const weakTopics = [...byTopic.entries()]
      .filter(([, rec]) => rec.correct < rec.total)
      .sort((a, b) => (a[1].correct / a[1].total) - (b[1].correct / b[1].total));

    let filter = wrong.length > 0 ? 'wrong' : 'all';
    const reviewList = h('div', { class: 'quiz-review-list' });

    const paintReviewCards = () => {
      clear(reviewList);
      const filtered = filter === 'wrong'
        ? answers.filter((a) => !a.correct)
        : filter === 'right'
          ? answers.filter((a) => a.correct)
          : answers;

      if (!filtered.length) {
        reviewList.append(h('p', { class: 'muted small' }, 'No questions in this filter.'));
        return;
      }

      for (const a of filtered) {
        reviewList.append(h('article', { class: `card quiz-review-card ${a.correct ? 'is-correct' : 'is-wrong'}` },
          h('div', { class: 'quiz-review-card-top' },
            h('strong', null, `Question ${a.num}`),
            a.topic && h('span', { class: 'pill' }, a.topic),
            h('span', { class: 'spacer' }),
            h('span', { class: `pill ${a.correct ? 'ok' : 'warn'}` }, a.correct ? 'Correct' : 'Incorrect')),
          h('div', { class: 'md quiz-review-q', html: renderMarkdown(a.q) }),
          h('div', { class: 'quiz-review-options' }, a.options.map((opt, oi) => {
            const isCorrect = oi === a.answer;
            const isPickedWrong = oi === a.pickedIndex && !isCorrect;
            const cls = isCorrect ? 'correct' : isPickedWrong ? 'wrong' : 'dim';
            return h('div', { class: `quiz-review-opt ${cls}` },
              h('span', { class: 'quiz-review-opt-ico', 'aria-hidden': 'true' },
                isCorrect ? ico('check', 14) : isPickedWrong ? ico('x', 14) : h('span', { class: 'quiz-review-bullet' }, String(oi + 1))),
              h('span', { class: 'md', html: renderMarkdown(opt, { inline: true }) }));
          })),
          a.explain && h('div', { class: 'quiz-review-explain' },
            ico('info', 14),
            h('div', { class: 'md', html: renderMarkdown(a.explain) }))));
      }
    };

    const startRetryWrong = () => {
      const retryQuiz = buildRetryWrongQuiz(quiz, wrong);
      if (!retryQuiz) return;
      transient.set(retryQuiz.id, retryQuiz);
      openView('quiz-run', { id: retryQuiz.id });
    };

    const startRetryAll = () => {
      if (quiz.transient) {
        const clone = { ...quiz, id: `retry-all-${Date.now()}` };
        transient.set(clone.id, clone);
        openView('quiz-run', { id: clone.id });
      } else {
        openView('quiz-run', { id: quiz.id });
      }
    };

    clear(root);
    root.append(
      h('div', { class: 'summary quiz-summary' },
        h('div', { class: `score-ring ${pct >= 80 ? 'ok' : pct < 50 ? 'bad' : ''}`, style: { '--pct': pct } }, h('span', null, `${pct}%`)),
        h('h1', null, pct >= 80 ? 'Excellent!' : pct >= 50 ? 'Good job' : 'Worth reviewing'),
        h('p', { class: 'muted' }, `${score} of ${total} correct · +${levelInfo().xp - startXp} XP`),
        h('div', { class: 'row center wrap' },
          wrong.length > 0 && h('button', { type: 'button', class: 'btn primary', onClick: startRetryWrong }, ico('refresh', 14), 'Retry missed only'),
          h('button', { type: 'button', class: 'btn', onClick: startRetryAll }, 'Retry all'),
          quiz.source && h('button', { type: 'button', class: 'btn', onClick: () => openFile(quiz.source) }, 'Open material'),
          h('button', { type: 'button', class: 'btn', onClick: () => openView('quiz') }, 'Back'),
          h('button', { type: 'button', class: 'btn', onClick: () => openView('stats') }, 'View progress')),
        weakTopics.length > 0 && h('div', { class: 'card left' },
          h('h3', null, 'Topics to reinforce'),
          h('div', { class: 'list flat' }, weakTopics.map(([topic, rec]) => {
            const tpPct = Math.round((rec.correct / rec.total) * 100);
            return h('div', { class: 'list-row' },
              ico('target', 14),
              h('span', { class: 'grow' }, topic),
              h('span', { class: `pill ${tpPct < 50 ? 'warn' : ''}` }, `${tpPct}% (${rec.correct}/${rec.total})`));
          }))),
        h('section', { class: 'quiz-review-section left' },
          h('div', { class: 'quiz-review-head' },
            h('h3', null, 'Question review'),
            segmented(
              [
                { value: 'wrong', label: `Incorrect (${wrong.length})` },
                { value: 'all', label: `All (${answers.length})` },
                { value: 'right', label: `Correct (${rightCount})` },
              ],
              filter,
              (v) => { filter = v; paintReviewCards(); },
            )),
          reviewList)));

    paintReviewCards();
  };

  const choose = (i) => {
    if (picked != null) return;
    picked = i;
    const q = questions[index];
    const correct = i === q.answer;
    answers.push({
      num: index + 1,
      topic: q.topic || quiz.title,
      correct,
      q: q.q,
      options: q.options.slice(),
      answer: q.answer,
      pickedIndex: i,
      picked: q.options[i],
      right: q.options[q.answer],
      explain: q.explain,
    });
    recordQuizAnswer(quiz, q, correct);
    paint();
  };
  const advance = () => { if (picked == null) return; picked = null; index++; if (index >= questions.length) finish(); else paint(); };

  const paint = () => {
    clear(root);
    const q = questions[index];
    root.append(
      h('div', { class: 'review-top' },
        h('button', { class: 'icon-btn', title: 'Exit quiz', 'aria-label': 'Exit quiz', onClick: () => openView('quiz') }, ico('x', 16)),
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
        index + 1 >= questions.length ? 'See results' : 'Next', h('kbd', null, '↩'))));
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
