// Progresso: sequência, XP, tempo de estudo, domínio por cadeira, pontos fracos e conquistas.
import { h, clear, ico, dayKey, formatDuration, emptyState } from '../dom.js';
import { state, on, subject, getSubjectIds, streak, levelInfo, today, retention, secondsInLastDays, mastery, weakTopics, topicStats, cardCounts, ACHIEVEMENTS, spaceCards, spaceReviews } from '../state.js';
import { openView } from '../router.js';

// ---------- Tooltip compartilhado pelos gráficos ----------
let tip;
function showTip(target, content) {
  if (!tip) { tip = h('div', { class: 'chart-tip', role: 'tooltip' }); document.body.append(tip); }
  clear(tip).append(content);
  tip.hidden = false;
  const r = target.getBoundingClientRect();
  const t = tip.getBoundingClientRect();
  tip.style.left = `${Math.max(8, Math.min(window.innerWidth - t.width - 8, r.left + r.width / 2 - t.width / 2))}px`;
  tip.style.top = `${r.top - t.height - 8 < 8 ? r.bottom + 8 : r.top - t.height - 8}px`;
}
const hideTip = () => { if (tip) tip.hidden = true; };
function withTip(el, build) {
  el.addEventListener('mouseenter', () => showTip(el, build()));
  el.addEventListener('mouseleave', hideTip);
  el.addEventListener('focus', () => showTip(el, build()));
  el.addEventListener('blur', hideTip);
  return el;
}

const longDate = (d) => d.toLocaleDateString('pt-BR', { weekday: 'short', day: 'numeric', month: 'short' });

export function tile(label, value, sub, iconName) {
  return h('div', { class: 'tile' },
    h('span', { class: 'tile-label' }, iconName && ico(iconName, 13), label),
    h('span', { class: 'tile-value' }, value),
    sub && h('span', { class: 'tile-sub' }, sub));
}

// Mapa de calor de atividade (XP por dia): uma só cor, do claro ao escuro.
function heatmap(weeks = 20) {
  const goal = state.data.settings.dailyGoalXp;
  const end = new Date();
  end.setHours(12, 0, 0, 0);
  const start = new Date(end);
  start.setDate(start.getDate() - (weeks * 7 - 1) - ((end.getDay() + 6) % 7 === 6 ? 0 : 0));
  // Alinha o início a uma segunda-feira.
  start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  const grid = h('div', { class: 'heatmap', role: 'img', 'aria-label': 'Atividade diária nas últimas semanas' });
  const months = h('div', { class: 'heatmap-months' });
  let lastMonth = -1;
  for (const d = new Date(start); d <= end;) {
    const col = h('div', { class: 'hm-col' });
    const monthLabel = d.getMonth() !== lastMonth ? d.toLocaleDateString('pt-BR', { month: 'short' }).replace('.', '') : '';
    lastMonth = d.getMonth();
    months.append(h('span', null, monthLabel));
    for (let i = 0; i < 7; i++) {
      if (d > end) { col.append(h('span', { class: 'hm-cell future' })); d.setDate(d.getDate() + 1); continue; }
      const rec = state.data.days[dayKey(d)];
      const xp = rec?.xp || 0;
      const level = xp === 0 ? 0 : xp < goal * 0.5 ? 1 : xp < goal ? 2 : xp < goal * 2 ? 3 : 4;
      const when = new Date(d);
      col.append(withTip(h('span', { class: 'hm-cell', tabIndex: -1, dataset: { l: level } }), () => h('div', null,
        h('strong', null, longDate(when)),
        h('div', null, xp ? `${xp} XP · ${formatDuration(rec.seconds || 0)} · ${rec.reviews || 0} revisões` : 'Sem atividade'))));
      d.setDate(d.getDate() + 1);
    }
    grid.append(col);
  }
  return h('div', { class: 'heatmap-wrap' }, months, grid,
    h('div', { class: 'heatmap-legend muted small' }, 'Menos', [0, 1, 2, 3, 4].map((l) => h('span', { class: 'hm-cell', dataset: { l } })), 'Mais'));
}

// Tempo de estudo por dia, empilhado por cadeira (cor segue a cadeira, ordem fixa).
function timeChart(days = 14) {
  const ids = getSubjectIds();
  const series = [];
  const d = new Date();
  d.setDate(d.getDate() - (days - 1));
  let max = 0;
  const used = new Set();
  for (let i = 0; i < days; i++) {
    const rec = state.data.days[dayKey(d)] || {};
    const by = rec.bySubject || {};
    const known = ids.reduce((n, id) => n + (by[id] || 0), 0);
    const other = Math.max(0, (rec.seconds || 0) - known);
    for (const id of ids) if (by[id]) used.add(id);
    series.push({ date: new Date(d), by, other, total: rec.seconds || 0 });
    max = Math.max(max, rec.seconds || 0);
    d.setDate(d.getDate() + 1);
  }
  if (!max) return h('p', { class: 'muted pad' }, 'O tempo é contado automaticamente enquanto você lê, revisa ou faz quizzes.');
  // Eixo em minutos, com teto "redondo".
  const maxMin = max / 60;
  const step = maxMin <= 20 ? 5 : maxMin <= 60 ? 15 : maxMin <= 120 ? 30 : 60;
  const top = Math.ceil(maxMin / step) * step;
  const ticks = [];
  for (let t = 0; t <= top; t += step) ticks.push(t);
  const hasOther = series.some((s) => s.other > 0);
  const plot = h('div', { class: 'bars-plot' },
    h('div', { class: 'bars-grid' }, ticks.map((t) => h('span', { style: { bottom: `${(t / top) * 100}%` } }, h('em', null, t >= 60 && t % 60 === 0 ? `${t / 60} h` : `${t} min`)))),
    h('div', { class: 'bars-cols' }, series.map((s) => {
      const col = h('div', { class: 'bar-col', tabIndex: 0 },
        h('div', { class: 'bar-stack', style: { height: `${(s.total / 60 / top) * 100}%` } },
          ids.filter((id) => s.by[id]).map((id) => h('span', { class: 'bar-seg', style: { flexGrow: s.by[id], background: subject(id).color } })),
          s.other > 0 && h('span', { class: 'bar-seg other', style: { flexGrow: s.other } })),
        h('span', { class: 'bar-label' }, s.date.toLocaleDateString('pt-BR', { weekday: 'narrow' })));
      return withTip(col, () => h('div', null, h('strong', null, longDate(s.date)),
        s.total ? [
          ...ids.filter((id) => s.by[id]).map((id) => h('div', { class: 'tip-row' }, h('span', { class: 'dot', style: { background: subject(id).color } }), h('span', null, subject(id).name), h('b', null, formatDuration(s.by[id])))),
          s.other > 0 && h('div', { class: 'tip-row' }, h('span', { class: 'dot other' }), h('span', null, 'Geral'), h('b', null, formatDuration(s.other))),
          h('div', { class: 'tip-row total' }, h('span', null, 'Total'), h('b', null, formatDuration(s.total))),
        ] : h('div', null, 'Sem estudo registrado')));
    })));
  const legend = h('div', { class: 'legend' },
    ids.filter((id) => used.has(id)).map((id) => h('span', null, h('span', { class: 'dot', style: { background: subject(id).color } }), subject(id).name)),
    hasOther && h('span', null, h('span', { class: 'dot other' }), 'Geral'));
  return h('div', { class: 'bars' }, legend, plot);
}

// Cartões que vencem nos próximos dias (série única).
function forecast(days = 14) {
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const counts = new Array(days).fill(0);
  for (const c of spaceCards()) {
    if (c.srs.state === 'new') continue;
    const idx = Math.max(0, Math.floor((c.srs.due - startOfToday) / 86400000));
    if (idx < days) counts[idx]++;
  }
  const max = Math.max(...counts);
  if (!max) return h('p', { class: 'muted pad' }, 'Sem revisões agendadas. Os cartões aparecem aqui depois da primeira revisão.');
  return h('div', { class: 'bars' }, h('div', { class: 'bars-plot short' }, h('div', { class: 'bars-cols' }, counts.map((n, i) => {
    const date = new Date(startOfToday + i * 86400000);
    return withTip(h('div', { class: 'bar-col', tabIndex: 0 },
      h('span', { class: 'bar-value' }, n || ''),
      h('div', { class: 'bar-stack', style: { height: `${(n / max) * 100}%` } }, n > 0 && h('span', { class: 'bar-seg accent', style: { flexGrow: 1 } })),
      h('span', { class: 'bar-label' }, i === 0 ? 'hoje' : date.getDate())),
    () => h('div', null, h('strong', null, i === 0 ? 'Hoje' : longDate(date)), h('div', null, `${n} ${n === 1 ? 'cartão' : 'cartões'} para revisar`)));
  }))));
}

export function weakList({ subjectId = null, limit = 6 } = {}) {
  const weak = weakTopics({ subjectId, limit });
  if (!weak.length) return null;
  return h('div', { class: 'list flat' }, weak.map((w) => {
    const s = subject(w.subject);
    const pct = Math.round(w.accuracy * 100);
    const hasCards = spaceCards().some((c) => c.subject === w.subject && (c.topic || '') && c.topic === w.topic) || w.cards > 0;
    return h('div', { class: 'list-row weak-row' },
      h('span', { class: 'dot', style: { background: s.color } }),
      h('div', { class: 'weak-main' }, h('strong', null, w.topic), h('span', { class: 'muted small' }, `${s.name} · ${w.total} tentativas${w.lapses ? ` · esquecido ${w.lapses}×` : ''}`)),
      h('div', { class: 'meter', title: `${pct}% de acerto` }, h('span', { style: { width: `${pct}%` } })),
      h('span', { class: 'weak-pct' }, `${pct}%`),
      hasCards
        ? h('button', { class: 'btn small', onClick: () => openView('review', { subject: w.subject, topic: w.topic, cram: true }) }, 'Praticar')
        : h('span', { class: 'btn-placeholder' }));
  }));
}

export function masteryRows() {
  const ids = getSubjectIds();
  return h('div', { class: 'list flat' }, ids.map((id) => {
    const s = subject(id);
    const m = mastery(id);
    const c = cardCounts(id);
    const week = secondsInLastDays(7, id);
    return h('div', { class: 'list-row mastery-row' },
      h('span', { class: 'deck-emoji small' }, s.emoji),
      h('div', { class: 'weak-main' }, h('strong', null, s.name),
        h('span', { class: 'muted small' }, `${c.total} cartões · ${formatDuration(week)} esta semana`)),
      h('div', { class: 'meter subject', style: { '--subject': s.color }, title: m == null ? 'Sem dados ainda' : `Domínio ${Math.round(m * 100)}%` }, h('span', { style: { width: `${Math.round((m || 0) * 100)}%` } })),
      h('span', { class: 'weak-pct' }, m == null ? '—' : `${Math.round(m * 100)}%`));
  }));
}

export function renderStats(container) {
  const page = h('div', { class: 'page' });
  container.append(page);
  const paint = () => {
    hideTip();
    clear(page);
    const s = streak();
    const lvl = levelInfo();
    const ret = retention(30);
    const totalSeconds = Object.values(state.data.days).reduce((n, d) => n + (d.seconds || 0), 0);
    page.append(h('header', { class: 'page-header' }, h('div', null, h('h1', null, 'Progresso'), h('p', { class: 'muted' }, 'Onde você está forte e onde vale a pena focar'))));

    page.append(h('div', { class: 'tiles' },
      tile('Sequência', `${s.count} ${s.count === 1 ? 'dia' : 'dias'}`, s.todayActive ? `Recorde: ${s.best}` : (s.count ? 'Estude hoje para manter' : 'Comece hoje'), 'flame'),
      h('div', { class: 'tile' }, h('span', { class: 'tile-label' }, ico('bolt', 13), 'Nível'), h('span', { class: 'tile-value' }, lvl.level),
        h('span', { class: 'progress thin' }, h('span', { style: { width: `${lvl.progress * 100}%` } })),
        h('span', { class: 'tile-sub' }, `${lvl.into} / ${lvl.span} XP`)),
      tile('Hoje', `${today().xp} XP`, `Meta: ${state.data.settings.dailyGoalXp} XP`, 'target'),
      tile('Esta semana', formatDuration(secondsInLastDays(7)), `Total: ${formatDuration(totalSeconds)}`, 'clock'),
      tile('Retenção (30 dias)', ret == null ? '—' : `${Math.round(ret * 100)}%`, `${spaceReviews().length} revisões no total`, 'brain')));

    const weak = weakList({ limit: 8 });
    page.append(
      h('div', { class: 'cols' },
        h('section', { class: 'card' }, h('h2', { class: 'card-title' }, 'Pontos fracos'),
          weak || h('p', { class: 'muted pad' }, topicStats().length
            ? 'Nenhum tema abaixo de 80% de acerto. Continue assim!'
            : 'Depois de algumas revisões e quizzes, os temas com menor taxa de acerto aparecem aqui.')),
        h('section', { class: 'card' }, h('h2', { class: 'card-title' }, 'Domínio por cadeira'),
          getSubjectIds().length ? masteryRows() : h('p', { class: 'muted pad' }, 'Sem cadeiras ainda.'))),
      h('section', { class: 'card' }, h('h2', { class: 'card-title' }, 'Tempo de estudo · últimos 14 dias'), timeChart(14)),
      h('div', { class: 'cols' },
        h('section', { class: 'card' }, h('h2', { class: 'card-title' }, 'Atividade'), heatmap(20)),
        h('section', { class: 'card' }, h('h2', { class: 'card-title' }, 'Revisões previstas'), forecast(14))),
      h('section', { class: 'card' }, h('h2', { class: 'card-title' }, 'Conquistas'),
        h('div', { class: 'achievements' }, ACHIEVEMENTS.map((a) => {
          const got = state.data.achievements[a.id];
          return h('div', { class: `achievement ${got ? 'got' : ''}`, title: got ? `Conquistado em ${new Date(got).toLocaleDateString('pt-BR')}` : 'Por conquistar' },
            h('span', { class: 'achievement-ico' }, ico(got ? a.icon : 'lock', 20)), h('strong', null, a.name), h('span', { class: 'muted small' }, a.desc));
        }))));
  };
  paint();
  let timer = null;
  const off = on('change', () => { clearTimeout(timer); timer = setTimeout(paint, 400); });
  return () => { off(); clearTimeout(timer); hideTip(); };
}

export { emptyState };
