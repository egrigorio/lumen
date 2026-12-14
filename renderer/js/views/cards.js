// Flashcards: baralhos por cadeira, navegador de cartões, editor e sessão de revisão espaçada.
import { h, clear, ico, modal, toast, confirmDialog, emptyState, debounce, baseName, isModKey, fmtShortcut } from '../dom.js';
import { state, on, subject, getSubjectIds, cardCounts, dueCards, addCards, updateCard, deleteCards, reviewCard, topicOf, mastery, levelInfo, spaceCards } from '../state.js';
import { openView, openFile, setLeaveGuard } from '../router.js';
import { previewIntervals, isDue, formatInterval } from '../lib/srs.js';
import { renderMarkdown } from '../md.js';

const NEW_PER_SESSION = 20;

export function openCardEditor({ card = null, subjectId = null, source = null } = {}) {
  const ids = getSubjectIds();
  const sel = h('select', { class: 'select' }, ids.map((id) => h('option', { value: id, selected: id === (card?.subject || subjectId || ids[0]) }, `${subject(id).emoji} ${subject(id).name}`)));
  const topic = h('input', { class: 'input', value: card?.topic || '', placeholder: 'e.g. Lexical analysis' });
  const front = h('textarea', { class: 'textarea', rows: 3, value: card?.front || '', placeholder: 'Question or term', autofocus: true });
  const back = h('textarea', { class: 'textarea', rows: 5, value: card?.back || '', placeholder: 'Answer (Markdown and $LaTeX$ supported)' });
  const save = (again) => {
    const f = front.value.trim();
    const b = back.value.trim();
    if (!f || !b) { toast('Fill in both front and back.', { kind: 'error' }); return; }
    if (card) updateCard(card.id, { subject: sel.value, topic: topic.value.trim(), front: f, back: b });
    else if (!addCards([{ front: f, back: b, topic: topic.value.trim() }], { subjectId: sel.value, source })) { toast('A card with that front already exists.', { kind: 'error' }); return; }
    if (again) { front.value = ''; back.value = ''; front.focus(); toast('Card added', { kind: 'success', timeout: 1200 }); } else m.close();
  };
  const onKey = (e) => { if (e.key === 'Enter' && isModKey(e)) { e.preventDefault(); save(!card); } };
  front.addEventListener('keydown', onKey);
  back.addEventListener('keydown', onKey);
  const m = modal({
    title: card ? 'Edit flashcard' : 'New flashcard',
    width: 520,
    body: [
      h('div', { class: 'row gap' }, h('label', { class: 'field grow' }, h('span', null, 'Course'), sel), h('label', { class: 'field grow' }, h('span', null, 'Topic'), topic)),
      h('label', { class: 'field' }, h('span', null, 'Front'), front),
      h('label', { class: 'field' }, h('span', null, 'Back'), back),
      !card && h('p', { class: 'muted small' }, fmtShortcut('⌘↩ adds and moves to the next card.')),
    ],
    footer: [
      card && h('button', { class: 'btn danger-text', onClick: async () => {
        if (await confirmDialog({ title: 'Delete card?', message: 'Review history for this card will remain in your stats.', confirmLabel: 'Delete', danger: true })) { deleteCards([card.id]); m.close(); }
      } }, 'Delete'),
      h('span', { class: 'spacer' }),
      h('button', { class: 'btn', onClick: () => m.close() }, 'Cancel'),
      h('button', { class: 'btn primary', onClick: () => save(false) }, card ? 'Save' : 'Add'),
    ],
  });
}

function dueLabel(card, now) {
  if (card.srs.state === 'new') return 'New';
  if (isDue(card.srs, now)) return 'Due today';
  return `in ${formatInterval(card.srs.due - now)}`;
}

export function renderCards(container, params = {}) {
  let filterSubject = params.subject || '';
  let query = '';
  const page = h('div', { class: 'page' });
  container.append(page);

  const paint = () => {
    const now = Date.now();
    const all = cardCounts();
    clear(page);
    page.append(h('header', { class: 'page-header' },
      h('div', null, h('h1', null, 'Flashcards'),
        h('p', { class: 'muted' }, all.total ? `${all.total} ${all.total === 1 ? 'card' : 'cards'} · ${all.due} due today` : 'Spaced repetition for long-term memory')),
      h('div', { class: 'row' },
        h('button', { class: 'btn', onClick: () => openCardEditor({ subjectId: filterSubject || null }) }, ico('plus', 14), 'New card'),
        h('button', { class: 'btn primary', disabled: all.due === 0, onClick: () => openView('review', {}) }, ico('play', 13), all.due ? `Review ${all.due}` : 'Nothing to review'))));

    if (!all.total) {
      page.append(emptyState('cards', 'No flashcards yet',
        'Create cards manually, write "Question :: Answer" in a note, or open a PDF/note and use "Generate flashcards" in the inspector.',
        h('button', { class: 'btn primary', onClick: () => openCardEditor() }, 'Create first card')));
      return;
    }

    const decks = h('div', { class: 'grid' });
    for (const id of getSubjectIds()) {
      const c = cardCounts(id);
      if (!c.total) continue;
      const s = subject(id);
      const m = mastery(id);
      decks.append(h('div', { class: 'card deck', style: { '--subject': s.color } },
        h('div', { class: 'deck-head' }, h('span', { class: 'deck-emoji' }, s.emoji), h('div', null, h('h3', null, s.name), h('span', { class: 'muted small' }, `${c.total} ${c.total === 1 ? 'card' : 'cards'}`))),
        h('div', { class: 'deck-counts' },
          h('span', { class: 'count due' }, h('strong', null, c.due), 'due'),
          h('span', { class: 'count' }, h('strong', null, c.fresh), 'new'),
          h('span', { class: 'count' }, h('strong', null, c.mature), 'mature')),
        h('div', { class: 'progress subject', title: m == null ? 'No data' : `Mastery ${Math.round(m * 100)}%` }, h('span', { style: { width: `${Math.round((m || 0) * 100)}%` } })),
        h('div', { class: 'row' },
          h('button', { class: 'btn primary small', disabled: c.due === 0, onClick: () => openView('review', { subject: id }) }, c.due ? `Review ${c.due}` : 'Up to date'),
          h('button', { class: 'btn small', title: 'Practice all cards without changing the schedule', onClick: () => openView('review', { subject: id, cram: true }) }, 'Practice all'))));
    }
    page.append(decks);

    const search = h('input', { class: 'input search', type: 'search', placeholder: 'Filter cards…', value: query });
    const sel = h('select', { class: 'select' }, h('option', { value: '' }, 'All courses'),
      getSubjectIds().filter((id) => cardCounts(id).total).map((id) => h('option', { value: id, selected: id === filterSubject }, subject(id).name)));
    const list = h('div', { class: 'list' });
    const paintList = () => {
      clear(list);
      const q = query.toLowerCase();
      const rows = spaceCards()
        .filter((c) => (!filterSubject || c.subject === filterSubject) && (!q || `${c.front}\n${c.back}\n${c.topic}`.toLowerCase().includes(q)))
        .sort((a, b) => a.srs.due - b.srs.due);
      for (const c of rows.slice(0, 300)) {
        list.append(h('button', { class: 'list-row card-row', onClick: () => openCardEditor({ card: c }) },
          h('span', { class: 'dot', style: { background: subject(c.subject).color } }),
          h('span', { class: 'card-row-front' }, c.front),
          h('span', { class: 'card-row-back muted' }, c.back.replace(/\s+/g, ' ')),
          h('span', { class: 'pill' }, topicOf(c)),
          c.srs.lapses > 0 && h('span', { class: 'pill warn', title: 'Times forgotten' }, `${c.srs.lapses}×`),
          h('span', { class: `card-row-due muted ${isDue(c.srs, now) ? 'due' : ''}` }, dueLabel(c, now))));
      }
      if (!rows.length) list.append(h('p', { class: 'muted center pad' }, 'No cards match the filter.'));
      if (rows.length > 300) list.append(h('p', { class: 'muted center pad' }, `Showing 300 of ${rows.length}. Use the filter to see the rest.`));
    };
    search.addEventListener('input', debounce(() => { query = search.value; paintList(); }, 120));
    sel.addEventListener('change', () => { filterSubject = sel.value; paintList(); });
    page.append(h('div', { class: 'section-head' }, h('h2', null, 'All cards'), h('div', { class: 'row' }, sel, search)), list);
    paintList();
  };

  paint();
  const off = on('change', (what) => { if (what === 'cards' || what === 'review') setTimeout(() => { if (!document.querySelector('.modal')) paint(); }, 0); });
  return () => off();
}

// ---------- Sessão de revisão ----------
function buildQueue(params) {
  const now = Date.now();
  let pool = spaceCards().filter((c) => (!params.subject || c.subject === params.subject)
    && (!params.source || c.source === params.source)
    && (!params.file || c.file === params.file)
    && (!params.loose || (!c.file && !c.source))
    && (!params.topic || topicOf(c) === params.topic));
  if (!params.cram) pool = pool.filter((c) => isDue(c.srs, now));
  const learning = pool.filter((c) => c.srs.state === 'learning' || c.srs.state === 'relearning');
  const review = pool.filter((c) => c.srs.state === 'review').sort((a, b) => a.srs.due - b.srs.due);
  let fresh = pool.filter((c) => c.srs.state === 'new');
  if (!params.cram) fresh = fresh.slice(0, NEW_PER_SESSION);
  if (params.cram) {
    // Na prática livre, os cartões com mais falhas vêm primeiro.
    return [...learning, ...review, ...fresh].sort((a, b) => (b.srs.lapses || 0) - (a.srs.lapses || 0)).map((c) => c.id);
  }
  return [...learning, ...review, ...fresh].map((c) => c.id);
}

export function renderReview(container, params = {}) {
  const queue = buildQueue(params);
  const total = queue.length;
  const startXp = levelInfo().xp;
  const startedAt = Date.now();
  let done = 0;
  let correct = 0;
  let revealed = false;
  let current = null;
  const root = h('div', { class: 'review' });
  container.append(root);

  const scope = params.topic || (params.source && baseName(params.source)) || (params.subject && subject(params.subject).name) || 'All courses';

  const finish = () => {
    current = null;
    clear(root);
    const gained = levelInfo().xp - startXp;
    if (!total) {
      root.append(emptyState('check', 'All caught up', 'No cards to review right now.',
        h('button', { class: 'btn primary', onClick: () => openView('cards') }, 'Back to flashcards')));
      return;
    }
    const pct = done ? Math.round((correct / done) * 100) : 0;
    root.append(h('div', { class: 'summary' },
      h('div', { class: 'summary-badge' }, ico('trophy', 36)),
      h('h1', null, 'Session complete'),
      h('p', { class: 'muted' }, scope),
      h('div', { class: 'summary-stats' },
        h('div', { class: 'tile' }, h('span', { class: 'tile-value' }, done), h('span', { class: 'tile-label' }, 'reviews')),
        h('div', { class: 'tile' }, h('span', { class: 'tile-value' }, `${pct}%`), h('span', { class: 'tile-label' }, 'recalled')),
        h('div', { class: 'tile' }, h('span', { class: 'tile-value' }, `+${gained}`), h('span', { class: 'tile-label' }, 'XP')),
        h('div', { class: 'tile' }, h('span', { class: 'tile-value' }, `${Math.max(1, Math.round((Date.now() - startedAt) / 60000))}`), h('span', { class: 'tile-label' }, 'min'))),
      h('div', { class: 'row center' },
        h('button', { class: 'btn', onClick: () => openView('stats') }, 'View progress'),
        h('button', { class: 'btn primary', autofocus: true, onClick: () => openView('cards') }, 'Done'))));
  };

  const grade = (g) => {
    if (!current || !revealed) return;
    const wasDue = isDue(current.srs);
    const card = reviewCard(current.id, g, { cram: Boolean(params.cram) && !wasDue });
    done++;
    if (g > 1) correct++;
    // Cartões ainda em aprendizagem (ou errados) voltam ao fim da fila nesta sessão.
    if (g === 1 || (card && (card.srs.state === 'learning' || card.srs.state === 'relearning') && !params.cram)) queue.push(current.id);
    next();
  };

  const reveal = () => { if (current && !revealed) { revealed = true; paint(); } };

  const paint = () => {
    clear(root);
    const s = subject(current.subject);
    const remaining = queue.length + 1;
    const previews = previewIntervals(current.srs);
    root.append(
      h('div', { class: 'review-top' },
        h('button', { class: 'icon-btn', title: 'End session', 'aria-label': 'End session', onClick: finish }, ico('x', 16)),
        h('div', { class: 'progress grow' }, h('span', { style: { width: `${(done / (done + remaining)) * 100}%` } })),
        h('span', { class: 'muted small' }, `${remaining} remaining`)),
      h('div', { class: 'flash', style: { '--subject': s.color } },
        h('div', { class: 'flash-meta' },
          h('span', { class: 'pill subject' }, `${s.emoji} ${s.name}`),
          h('span', { class: 'pill' }, topicOf(current)),
          params.cram && h('span', { class: 'pill' }, 'Free practice'),
          h('span', { class: 'spacer' }),
          current.source && h('button', { class: 'icon-btn', title: `Open ${baseName(current.source)}`, 'aria-label': 'Open source', onClick: () => openFile(current.source) }, ico('file-text', 14)),
          h('button', { class: 'icon-btn', title: 'Edit card (E)', 'aria-label': 'Edit card', onClick: () => openCardEditor({ card: current }) }, ico('edit', 14))),
        h('div', { class: 'flash-front md', html: renderMarkdown(current.front) }),
        revealed && h('hr'),
        revealed && h('div', { class: 'flash-back md', html: renderMarkdown(current.back) })),
      revealed
        ? h('div', { class: 'grade-bar' }, [[1, 'Again'], [2, 'Hard'], [3, 'Good'], [4, 'Easy']].map(([g, label]) =>
          h('button', { class: `grade-btn g${g}`, onClick: () => grade(g) },
            h('span', { class: 'grade-label' }, label), h('span', { class: 'grade-int' }, previews[g]), h('kbd', null, g))))
        : h('div', { class: 'grade-bar' }, h('button', { class: 'btn primary large', onClick: reveal }, 'Show answer', h('kbd', null, 'space'))));
  };

  const next = () => {
    revealed = false;
    let id;
    do { id = queue.shift(); current = id && state.data.cards.find((c) => c.id === id); } while (id && !current);
    if (!current) return finish();
    paint();
  };

  const onKey = (e) => {
    if (document.querySelector('.modal') || e.metaKey || e.ctrlKey || e.altKey) return;
    if (!current) return;
    if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); if (revealed) grade(3); else reveal(); }
    else if (revealed && ['1', '2', '3', '4'].includes(e.key)) { e.preventDefault(); grade(Number(e.key)); }
    else if (e.key.toLowerCase() === 'e') openCardEditor({ card: current });
  };
  document.addEventListener('keydown', onKey);
  const off = on('change', (what) => { if (what === 'cards' && current) setTimeout(() => {
    if (!current || document.querySelector('.modal')) return;
    current = state.data.cards.find((c) => c.id === current.id) || null;
    if (current) paint(); else next();
  }, 0); });
  setLeaveGuard(() => {});
  next();
  return () => { document.removeEventListener('keydown', onKey); off(); };
}
