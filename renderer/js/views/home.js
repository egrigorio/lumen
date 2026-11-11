// Início: meta diária, sequência, o que revisar hoje, cadeiras, arquivos recentes e pontos fracos.
import { h, clear, ico, baseName, relativeTime, formatDuration, stripExt } from '../dom.js';
import { state, on, subject, subjectOf, getSubjectIds, streak, levelInfo, today, cardCounts, mastery, recentFiles, fileMeta, secondsInLastDays } from '../state.js';
import { openView, openFile } from '../router.js';
import { kindOf } from '../lib/filetypes.js';
import { weakList } from './stats.js';
import { revealPath, createNoteIn, currentDir } from '../sidebar.js';

function ring(pct, label, sub) {
  const r = 34;
  const c = 2 * Math.PI * r;
  return h('div', { class: 'ring', html: `
    <svg width="84" height="84" viewBox="0 0 84 84" role="img" aria-label="${label}">
      <circle cx="42" cy="42" r="${r}" class="ring-track"/>
      <circle cx="42" cy="42" r="${r}" class="ring-fill" stroke-dasharray="${c}" stroke-dashoffset="${c * (1 - Math.min(1, pct))}" transform="rotate(-90 42 42)"/>
    </svg>` }, h('div', { class: 'ring-text' }, h('strong', null, label), h('span', null, sub)));
}

function fileChip(path) {
  const name = baseName(path);
  const sid = subjectOf(path);
  const meta = fileMeta(path);
  return h('button', { class: 'card file-chip', title: path, onClick: () => openFile(path) },
    h('span', { class: 'file-chip-ico', style: { '--subject': sid ? subject(sid).color : 'var(--accent)' } }, ico(kindOf(name).icon, 18)),
    h('span', { class: 'file-chip-text' }, h('strong', null, stripExt(name)),
      h('span', { class: 'muted small' }, [sid && subject(sid).name, meta.lastOpened && relativeTime(meta.lastOpened)].filter(Boolean).join(' · '))));
}

export function renderHome(container) {
  const page = h('div', { class: 'page' });
  container.append(page);
  const paint = () => {
    clear(page);
    const hour = new Date().getHours();
    const greeting = hour < 5 ? 'Boa madrugada' : hour < 12 ? 'Bom dia' : hour < 19 ? 'Boa tarde' : 'Boa noite';
    const s = streak();
    const lvl = levelInfo();
    const t = today();
    const goal = state.data.settings.dailyGoalXp;
    const counts = cardCounts();

    page.append(h('header', { class: 'page-header' },
      h('div', null, h('h1', null, greeting),
        h('p', { class: 'muted' }, new Date().toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' }))),
      h('div', { class: 'row' },
        h('button', { class: 'btn', onClick: () => createNoteIn(currentDir()) }, ico('edit', 14), 'Nova nota'),
        h('button', { class: 'btn primary', disabled: counts.due === 0, onClick: () => openView('review', {}) }, ico('play', 13), counts.due ? `Revisar ${counts.due} cartões` : 'Revisões em dia'))));

    page.append(h('div', { class: 'hero' },
      h('div', { class: 'card hero-goal' }, ring(t.xp / goal, `${t.xp}`, `de ${goal} XP`),
        h('div', null, h('h3', null, t.xp >= goal ? 'Meta de hoje cumprida' : 'Meta de hoje'),
          h('p', { class: 'muted' }, t.xp >= goal ? 'Tudo o que fizer agora é bônus.' : `Faltam ${goal - t.xp} XP — cerca de ${Math.max(1, Math.ceil((goal - t.xp) / 10))} cartões.`),
          h('p', { class: 'muted small' }, `${formatDuration(t.seconds)} de estudo · ${t.reviews} revisões hoje`))),
      h('div', { class: `card hero-stat ${s.todayActive ? 'on' : ''}` }, h('span', { class: 'hero-ico flame' }, ico('flame', 22)),
        h('span', { class: 'tile-value' }, s.count), h('span', { class: 'tile-label' }, s.count === 1 ? 'dia seguido' : 'dias seguidos'),
        h('span', { class: 'tile-sub' }, s.todayActive ? 'Sequência garantida hoje' : s.count ? 'Estude hoje para não perder' : 'Comece a sua sequência')),
      h('div', { class: 'card hero-stat' }, h('span', { class: 'hero-ico bolt' }, ico('bolt', 22)),
        h('span', { class: 'tile-value' }, `Nível ${lvl.level}`),
        h('span', { class: 'progress thin' }, h('span', { style: { width: `${lvl.progress * 100}%` } })),
        h('span', { class: 'tile-sub' }, `${lvl.span - lvl.into} XP para o nível ${lvl.level + 1}`))));

    const ids = getSubjectIds();
    if (ids.length) {
      page.append(h('div', { class: 'section-head' }, h('h2', null, 'Cadeiras')),
        h('div', { class: 'grid' }, ids.map((id) => {
          const sub = subject(id);
          const c = cardCounts(id);
          const m = mastery(id);
          return h('div', { class: 'card deck', style: { '--subject': sub.color } },
            h('button', { class: 'deck-head as-button', title: 'Mostrar na barra lateral', onClick: () => revealPath(`${id}/.`) },
              h('span', { class: 'deck-emoji' }, sub.emoji),
              h('div', null, h('h3', null, sub.name), h('span', { class: 'muted small' }, `${formatDuration(secondsInLastDays(7, id))} esta semana`))),
            h('div', { class: 'progress subject', title: m == null ? 'Sem dados ainda' : `Domínio ${Math.round(m * 100)}%` }, h('span', { style: { width: `${Math.round((m || 0) * 100)}%` } })),
            h('div', { class: 'deck-foot' },
              h('span', { class: 'muted small' }, m == null ? 'Domínio: sem dados' : `Domínio ${Math.round(m * 100)}%`),
              c.due > 0
                ? h('button', { class: 'btn small primary', onClick: () => openView('review', { subject: id }) }, `Revisar ${c.due}`)
                : h('span', { class: 'muted small' }, c.total ? `${c.total} cartões em dia` : 'Sem cartões')));
        })));
    }

    const recent = recentFiles(6);
    if (recent.length) page.append(h('div', { class: 'section-head' }, h('h2', null, 'Continuar de onde parou')), h('div', { class: 'grid small' }, recent.map(fileChip)));

    const weak = weakList({ limit: 4 });
    if (weak) {
      page.append(h('div', { class: 'section-head' }, h('h2', null, 'Onde focar'),
        h('button', { class: 'btn small ghost', onClick: () => openView('stats') }, 'Ver tudo')), h('section', { class: 'card' }, weak));
    }

    const starred = Object.entries(state.data.fileMeta).filter(([p, m]) => m.starred && (!state.index.length || state.index.includes(p))).map(([p]) => p);
    if (starred.length) page.append(h('div', { class: 'section-head' }, h('h2', null, 'Favoritos')), h('div', { class: 'grid small' }, starred.slice(0, 9).map(fileChip)));

    if (!recent.length && !counts.total) {
      page.append(h('section', { class: 'card tips' }, h('h2', { class: 'card-title' }, 'Por onde começar'),
        h('ul', null,
          h('li', null, ico('folder', 15), h('span', null, 'Abra slides, exames e notas pela barra lateral, ou use ', h('kbd', null, '⌘P'), ' para saltar para qualquer arquivo.')),
          h('li', null, ico('sparkles', 15), h('span', null, 'Com um PDF ou nota aberta, use "Gerar flashcards" ou "Gerar quiz" no inspetor à direita.')),
          h('li', null, ico('edit', 15), h('span', null, 'Crie notas com ', h('kbd', null, '⌘N'), '. Linhas "Pergunta :: Resposta" viram flashcards; [[nome]] liga notas entre si.')),
          h('li', null, ico('chart', 15), h('span', null, 'O tempo de estudo, a sequência e os pontos fracos são acompanhados automaticamente.')))));
    }
  };
  paint();
  let timer = null;
  const repaint = () => { clearTimeout(timer); timer = setTimeout(paint, 300); };
  const offs = [on('change', repaint), on('index', repaint)];
  return () => { offs.forEach((f) => f()); clearTimeout(timer); };
}
