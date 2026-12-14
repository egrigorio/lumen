// Diálogo limpo "Gerar resumo / flashcards / quiz" e "Perguntar à IA" sobre um material aberto.
import { h, clear, ico, modal, toast, uid, baseName, isModKey } from './dom.js';
import { state, subjectOf, subject, addCards, addQuiz, updateSettings } from './state.js';
import { openView, openFile } from './router.js';
import { renderMarkdown } from './md.js';
import { copyText, summaryNotePath, askNotePath } from './agent-prompts.js';
import { openAgyAuthModal, isAuthRequiredError } from './views/agy-auth-modal.js';
import { openCreateQuizModal } from './views/quiz.js';
import { openSettings } from './views/settings.js';

const api = window.lumen;

export function openGenerate({ path = null, subjectId = null, kind = 'cards' }) {
  if (kind === 'quiz' && !path) {
    openCreateQuizModal({ subjectId });
    return;
  }
  const sid = subjectId || subjectOf(path) || '_';
  const name = baseName(path);
  const providerLabel = state.ai.provider === 'opencode' ? 'OpenCode' : state.ai.provider === 'claude' ? 'Claude' : 'Antigravity';
  const body = h('div', { class: 'gen' });
  const footer = h('div', { class: 'row end' });
  let jobId = null;
  const m = modal({
    title: { cards: 'Generate flashcards', quiz: 'Generate quiz', summary: 'Generate summary', ask: `Ask ${providerLabel}` }[kind],
    width: kind === 'summary' || kind === 'ask' ? 640 : 480,
    body,
    footer,
    onClose: () => { if (jobId) api.ai.cancel(jobId); },
  });

  const isSummary = kind === 'summary';
  const isAsk = kind === 'ask';
  const textual = isSummary || isAsk;
  const ask = h('textarea', { class: 'textarea', rows: 5, placeholder: 'e.g. "explain slow start with a numerical example", "make a table comparing TCP and UDP", "what exam questions could come up on this?"', 'aria-label': 'What you want to ask' });
  const count = h('select', { class: 'select' }, (kind === 'cards' ? [8, 12, 20, 30] : [5, 10, 15, 20]).map((n) =>
    h('option', { value: n, selected: n === (kind === 'cards' ? 12 : 10) }, `${n} ${kind === 'cards' ? 'cards' : 'questions'}`)));
  const language = h('select', { class: 'select' },
    h('option', { value: '' }, 'Material language'), h('option', { value: 'português' }, 'Portuguese'), h('option', { value: 'inglês' }, 'English'));
  const focus = h('input', { class: 'input', placeholder: 'Optional — e.g. "chapter 3", "settings", "exam questions"' });
  const remember = h('input', { type: 'checkbox' });

  // ⌘↩ / Ctrl+Enter no campo do pedido envia ao CLI.
  ask.addEventListener('keydown', (e) => { if (e.key === 'Enter' && isModKey(e) && state.ai.available) { e.preventDefault(); confirmDirect(); } });

  const form = () => {
    const hasCli = state.ai.available;
    clear(body).append(
      h('div', { class: 'gen-source' }, ico('file-text', 16), h('div', null, h('strong', null, name), h('div', { class: 'muted small' }, `${subject(sid).emoji} ${subject(sid).name}`))),
      ...(isAsk ? [h('label', { class: 'field' }, h('span', null, 'What would you like to do or ask?'), ask)] : []),
      h('div', { class: 'row gap' },
        !textual && h('label', { class: 'field grow' }, h('span', null, 'Amount'), count),
        h('label', { class: 'field grow' }, h('span', null, 'Language'), language)),
      ...(isAsk ? [] : [h('label', { class: 'field' }, h('span', null, 'Focus (optional)'), focus)]),
      !hasCli && h('div', { class: 'notice' }, ico('info', 16),
        h('div', null,
          h('p', null, 'No AI provider connected. Configure Claude, Antigravity, or OpenCode in Settings.'),
          h('button', { type: 'button', class: 'link-btn', onClick: () => { m.close(); openSettings('ai'); } }, 'Open Settings'))),
    );
    clear(footer).append(
      h('button', { type: 'button', class: 'btn', onClick: () => m.close() }, 'Cancel'),
      h('button', {
        type: 'button',
        class: 'btn primary',
        disabled: !hasCli,
        autofocus: !isAsk && hasCli,
        title: `Uses ${providerLabel} (⌘↩)`,
        onClick: confirmDirect,
      }, ico('sparkles', 13), isAsk ? `Send to ${providerLabel}` : `Generate with ${providerLabel}`),
    );
    if (isAsk) requestAnimationFrame(() => ask.focus());
  };

  // A geração pelo CLI envia o conteúdo do arquivo ao provedor do modelo: pede confirmação na primeira vez.
  const confirmDirect = () => {
    if (isAsk && !ask.value.trim()) { ask.focus(); toast(`Write what you want to ask ${providerLabel}.`, { kind: 'error' }); return undefined; }
    if (state.data.settings.aiConsent) return run();
    clear(body).append(h('div', { class: 'notice' }, ico('info', 16),
      h('div', null,
        h('p', null, `This file's contents will be sent to the model provider via your local CLI (${providerLabel}) to generate the material. Avoid files with personal data.`),
        h('label', { class: 'check' }, remember, 'Don\'t ask again'))));
    clear(footer).append(h('button', { class: 'btn', onClick: form }, 'Back'), h('button', { class: 'btn primary', onClick: run }, 'Continue'));
    return undefined;
  };

  const run = async () => {
    if (remember.checked) updateSettings({ aiConsent: true });
    jobId = uid();
    clear(body).append(h('div', { class: 'gen-wait' }, h('div', { class: 'spinner' }),
      h('p', null, { cards: `${providerLabel} is reading the material and writing cards…`, quiz: `${providerLabel} is reading the material and preparing the quiz…`, summary: `${providerLabel} is reading the material and writing the summary…`, ask: `${providerLabel} is reading the material and preparing the answer…` }[kind]),
      h('p', { class: 'muted small' }, 'Long PDFs may take a minute or two.')));
    clear(footer).append(h('button', { class: 'btn', onClick: () => m.close() }, 'Cancel'));
    try {
      const res = await api.ai.generate({ id: jobId, kind, path, count: Number(count.value), language: language.value, focus: focus.value.trim(), ask: ask.value.trim() });
      jobId = null;
      if (!m.el.isConnected) return;
      if (kind === 'cards') reviewCards(res.cards);
      else if (textual) summaryDone(res);
      else quizDone(res);
    } catch (err) {
      jobId = null;
      if (!m.el.isConnected) return;
      if (isAuthRequiredError(err) && state.ai.provider === 'agy') {
        const connect = () => openAgyAuthModal({ onSuccess: () => { if (m.el.isConnected) run(); } });
        clear(body).append(h('div', { class: 'notice' }, ico('lock', 16), h('div', null,
          h('strong', null, 'Connect Antigravity to continue'),
          h('p', { class: 'muted small' }, 'Sign in with your Google account or enter an API key to generate material.'))));
        clear(footer).append(
          h('button', { class: 'btn', onClick: () => m.close() }, 'Close'),
          h('button', { class: 'btn primary', onClick: connect }, 'Connect Antigravity'));
        connect();
      } else {
        clear(body).append(h('div', { class: 'notice error' }, ico('alert', 16), h('p', null, err.message)));
        clear(footer).append(h('button', { class: 'btn', onClick: () => m.close() }, 'Close'), h('button', { class: 'btn primary', onClick: form }, 'Try again'));
      }
    }
  };

  const reviewCards = (cards) => {
    const checks = cards.map(() => true);
    const addBtn = h('button', { class: 'btn primary' });
    const paint = () => { const n = checks.filter(Boolean).length; addBtn.textContent = `Add ${n} ${n === 1 ? 'card' : 'cards'}`; addBtn.disabled = n === 0; };
    clear(body).append(h('p', { class: 'muted' }, 'Review the cards and uncheck any you don\'t want.'),
      h('div', { class: 'gen-list' }, cards.map((c, i) => {
        const cb = h('input', { type: 'checkbox', checked: true, onChange: () => { checks[i] = cb.checked; paint(); } });
        return h('label', { class: 'gen-card' }, cb, h('div', null,
          h('div', { class: 'gen-front md', html: renderMarkdown(c.front, { inline: true }) }),
          h('div', { class: 'gen-back md muted', html: renderMarkdown(c.back) }),
          c.topic && h('span', { class: 'pill' }, c.topic)));
      })));
    addBtn.addEventListener('click', () => {
      const added = addCards(cards.filter((_, i) => checks[i]), { subjectId: sid, source: path, origin: 'ai' });
      toast(`${added} flashcards added to ${subject(sid).name}`, { kind: 'success' });
      m.close();
    });
    paint();
    clear(footer).append(h('button', { class: 'btn', onClick: () => m.close() }, 'Discard'), addBtn);
  };

  const quizDone = (res) => {
    const quiz = addQuiz({ title: res.title || `Quiz · ${name}`, subjectId: sid, source: path, questions: res.questions });
    clear(body).append(h('div', { class: 'gen-wait' }, ico('check', 30, 'ok'),
      h('p', null, h('strong', null, quiz.title)), h('p', { class: 'muted' }, `${quiz.questions.length} questions saved to Quizzes.`)));
    clear(footer).append(h('button', { class: 'btn', onClick: () => m.close() }, 'Later'),
      h('button', { class: 'btn primary', onClick: () => { m.close(); openView('quiz-run', { id: quiz.id }); } }, 'Start quiz'));
  };

  const summaryDone = (res) => {
    const title = res.title || (isAsk ? `Answer · ${name}` : `Summary · ${name}`);
    const quote = ask.value.trim().split('\n').map((l) => `> ${l}`).join('\n');
    const text = isAsk
      ? `# ${title}\n\n> **Prompt to agy** about [[${path}]]:\n>\n${quote}\n\n${res.markdown}\n`
      : `# ${title}\n\n> AI-generated summary from [[${path}]]. Check against the source material before relying on it.\n\n${res.markdown}\n`;
    clear(body).append(h('div', { class: 'gen-summary md', html: renderMarkdown(text) }));
    const save = h('button', { class: 'btn primary', onClick: async () => {
      save.disabled = true;
      try {
        const target = await freePath(isAsk ? askNotePath(path, title) : summaryNotePath(path));
        await api.vault.writeNote(target, text);
        toast(isAsk ? 'Answer saved as note.' : 'Summary saved as note.', { kind: 'success' });
        m.close();
        openFile(target);
      } catch (err) {
        save.disabled = false;
        toast(`Could not save: ${err.message}`, { kind: 'error' });
      }
    } }, ico('check', 13), 'Save as note');
    clear(footer).append(
      h('button', { class: 'btn', onClick: async () => { if (await copyText(isAsk ? res.markdown : text)) toast(isAsk ? 'Answer copied.' : 'Summary copied.', { kind: 'success' }); } }, ico('copy', 13), 'Copy'),
      h('span', { class: 'spacer' }),
      isAsk ? h('button', { class: 'btn', onClick: form }, 'Ask something else') : '',
      h('button', { class: 'btn', onClick: () => m.close() }, isAsk ? 'Close' : 'Discard'), save);
  };

  form();
}

// Não sobrescreve um resumo anterior: acrescenta " 2", " 3"… ao nome.
async function freePath(rel) {
  const base = rel.replace(/\.md$/, '');
  for (let i = 1; ; i++) {
    const candidate = i === 1 ? rel : `${base} ${i}.md`;
    const exists = await api.vault.stat(candidate).then((s) => Boolean(s), () => false);
    if (!exists) return candidate;
  }
}
