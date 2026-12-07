// Busca no documento (⌘F): barra flutuante + provedores por tipo de conteúdo.
// Provedor: { setQuery(q), step(dir), clear(), reapply?() } e chama `report({ current, total, pending })`.
import { h, ico, debounce } from './dom.js';

// ---------- Realce (CSS Custom Highlight API) ----------
// Os realces são globais; juntamos os de todas as vistas ativas (pode haver dois painéis).
const live = new Map(); // provedor → { all: Range[], current: Range|null }
function paintHighlights() {
  if (!globalThis.CSS?.highlights) return;
  const all = [];
  const cur = [];
  for (const { all: a, current } of live.values()) { all.push(...a); if (current) cur.push(current); }
  CSS.highlights.set('lumen-find', new Highlight(...all));
  CSS.highlights.set('lumen-find-current', new Highlight(...cur));
}

const SKIP = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'INPUT', 'SELECT', 'NOSCRIPT']);

function scrollableParent(el) {
  for (let n = el; n; n = n.parentElement) {
    const s = getComputedStyle(n);
    if (/(auto|scroll)/.test(s.overflowY) && n.scrollHeight > n.clientHeight) return n;
  }
  return null;
}

export function pickMatchIndexForLine(text, matches, line) {
  if (!matches?.length || !Number.isInteger(line) || line <= 1) return 0;
  let offset = 0;
  let curLine = 1;
  while (curLine < line && offset < text.length) {
    const nl = text.indexOf('\n', offset);
    if (nl === -1) break;
    offset = nl + 1;
    curLine += 1;
  }
  const idx = matches.findIndex(([start]) => start >= offset);
  return idx >= 0 ? idx : 0;
}

export function pickRangeIndexForLine(ranges, line) {
  if (!ranges?.length || !Number.isInteger(line) || line < 1) return 0;
  let nearestIdx = -1;
  let nearestDiff = Infinity;
  for (let i = 0; i < ranges.length; i += 1) {
    const host = ranges[i].startContainer?.parentElement?.closest?.('[data-src-start]');
    if (!host) continue;
    const start = Number(host.getAttribute('data-src-start'));
    const end = Number(host.getAttribute('data-src-end') || start);
    if (!Number.isFinite(start)) continue;
    if (line >= start && line <= end) return i;
    const diff = Math.abs(start - line);
    if (diff < nearestDiff) { nearestDiff = diff; nearestIdx = i; }
  }
  return nearestIdx >= 0 ? nearestIdx : 0;
}

// Texto já renderizado (notas no modo leitura, código, notebooks, listas).
export function domProvider(getRoot, report) {
  let ranges = [];
  let index = -1;
  let query = '';
  const self = {
    setQuery(q, { line = null } = {}) {
      query = q;
      ranges = [];
      index = -1;
      const root = getRoot();
      if (q && root) {
        const needle = q.toLocaleLowerCase();
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
          acceptNode: (n) => {
            const p = n.parentElement;
            if (!p || SKIP.has(p.tagName) || p.closest('.find-bar, .katex-mathml')) return NodeFilter.FILTER_REJECT;
            return NodeFilter.FILTER_ACCEPT;
          },
        });
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const hay = n.data.toLocaleLowerCase();
          if (hay.length !== n.data.length) continue; // mapeamento de posições quebrado (raro)
          for (let i = hay.indexOf(needle); i !== -1; i = hay.indexOf(needle, i + needle.length)) {
            const r = new Range();
            r.setStart(n, i);
            r.setEnd(n, i + needle.length);
            ranges.push(r);
          }
        }
      }
      if (ranges.length) self.go(pickRangeIndexForLine(ranges, line), true);
      else { live.set(self, { all: [], current: null }); paintHighlights(); report({ current: 0, total: 0 }); }
    },
    go(i, fromQuery = false) {
      if (!ranges.length) return;
      // Se o conteúdo mudou (nota editada, recarregada), refaz a busca.
      if (!fromQuery && !ranges[0].startContainer.isConnected) { self.setQuery(query); return; }
      index = (i + ranges.length) % ranges.length;
      const r = ranges[index];
      live.set(self, { all: ranges, current: r });
      paintHighlights();
      const el = r.startContainer.parentElement;
      const box = r.getBoundingClientRect();
      const scroller = scrollableParent(el);
      if (scroller) {
        const sb = scroller.getBoundingClientRect();
        if (box.top < sb.top + 40 || box.bottom > sb.bottom - 40) scroller.scrollTop += box.top - sb.top - sb.height / 3;
        if (box.left < sb.left || box.right > sb.right) scroller.scrollLeft += box.left - sb.left - 40;
      } else el.scrollIntoView({ block: 'center' });
      report({ current: index + 1, total: ranges.length });
    },
    step(dir) { if (ranges.length) self.go(index + dir); else if (query) self.setQuery(query); },
    clear() { live.delete(self); paintHighlights(); },
    reapply() { if (query) self.setQuery(query); },
  };
  return self;
}

// Editor (textarea): não dá para realçar dentro; seleciona a ocorrência e rola até ela.
// Ao fechar a barra (Esc), o foco volta ao editor com a ocorrência selecionada.
export function textareaProvider(textarea, report) {
  let matches = [];
  let index = -1;
  const mirror = h('div', { 'aria-hidden': 'true' });
  const offsetOf = (pos) => {
    const cs = getComputedStyle(textarea);
    Object.assign(mirror.style, {
      position: 'absolute', visibility: 'hidden', top: '0', left: '-9999px', whiteSpace: 'pre-wrap', overflowWrap: 'break-word',
      width: `${textarea.clientWidth}px`, font: cs.font, lineHeight: cs.lineHeight, padding: cs.padding, letterSpacing: cs.letterSpacing, tabSize: cs.tabSize,
    });
    mirror.textContent = `${textarea.value.slice(0, pos)}​`;
    document.body.append(mirror);
    const top = mirror.scrollHeight;
    mirror.remove();
    return top;
  };
  const self = {
    setQuery(q, { line = null } = {}) {
      matches = [];
      index = -1;
      if (q) {
        const hay = textarea.value.toLocaleLowerCase();
        const needle = q.toLocaleLowerCase();
        for (let i = hay.indexOf(needle); i !== -1; i = hay.indexOf(needle, i + needle.length)) matches.push([i, i + needle.length]);
      }
      if (matches.length) self.go(pickMatchIndexForLine(textarea.value, matches, line)); else report({ current: 0, total: 0 });
    },
    go(i) {
      index = (i + matches.length) % matches.length;
      const [s, e] = matches[index];
      textarea.setSelectionRange(s, e);
      textarea.scrollTop = Math.max(0, offsetOf(s) - textarea.clientHeight / 3);
      report({ current: index + 1, total: matches.length });
    },
    step(dir) { if (matches.length) self.go(index + dir); },
    clear() {},
    onClose() { if (index >= 0) { const top = textarea.scrollTop; textarea.focus({ preventScroll: true }); textarea.scrollTop = top; } },
  };
  return self;
}

// ---------- Barra ----------
export function createFindBar({ getProvider, host }) {
  let provider = null;
  let open = false;
  const count = h('span', { class: 'find-count muted' });
  const input = h('input', { type: 'search', class: 'find-input', placeholder: 'Buscar no documento', spellcheck: false, 'aria-label': 'Buscar no documento' });
  const report = ({ current, total, pending }) => {
    if (pending) { count.textContent = '…'; return; }
    count.textContent = input.value ? (total ? `${current}/${total}` : 'Nada encontrado') : '';
    bar.classList.toggle('none', Boolean(input.value) && !total);
  };
  const bar = h('div', { class: 'find-bar', role: 'search', hidden: true },
    ico('search', 13), input, count,
    h('button', { class: 'icon-btn small', title: 'Anterior (⇧⌘G)', 'aria-label': 'Ocorrência anterior', onClick: () => step(-1) }, ico('chevron-left', 14, 'rot90')),
    h('button', { class: 'icon-btn small', title: 'Próxima (⌘G)', 'aria-label': 'Próxima ocorrência', onClick: () => step(1) }, ico('chevron-right', 14, 'rot90')),
    h('button', { class: 'icon-btn small', title: 'Fechar (Esc)', 'aria-label': 'Fechar busca', onClick: () => close() }, ico('x', 13)));
  host.append(bar);

  const ensureProvider = () => {
    const next = getProvider(report);
    if (next !== provider) { provider?.clear(); provider = next; return true; }
    return false;
  };
  let pending = false;
  const search = () => { pending = false; ensureProvider(); provider?.setQuery(input.value); };
  const run = debounce(search, 140);
  input.addEventListener('input', () => { pending = true; run(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); step(e.shiftKey ? -1 : 1); }
    else if (e.key === 'Escape') { e.preventDefault(); close(); }
  });

  function step(dir) {
    if (!open) { show(); return; }
    if (pending) { run.cancel(); search(); return; }
    if (ensureProvider()) provider?.setQuery(input.value);
    else provider?.step(dir);
  }
  function show() {
    const sel = String(window.getSelection() || '').trim();
    if (sel && !sel.includes('\n') && sel.length < 80) input.value = sel;
    bar.hidden = false;
    open = true;
    input.focus();
    input.select();
    ensureProvider();
    if (input.value) provider?.setQuery(input.value);
  }
  function openQuery(q, { line = null } = {}) {
    const clean = String(q || '').trim();
    if (!clean) return;
    run.cancel();
    pending = false;
    input.value = clean;
    bar.hidden = false;
    open = true;
    ensureProvider();
    provider?.setQuery(clean, { line });
  }
  function close() {
    if (!open) return;
    open = false;
    bar.hidden = true;
    provider?.clear();
    provider?.onClose?.();
    provider = null;
  }
  return {
    command(kind) {
      if (kind === 'open') show();
      else step(kind === 'prev' ? -1 : 1);
    },
    openQuery,
    close,
    // Ao esconder a vista, os realces saem; ao voltar, são refeitos.
    suspend() { provider?.clear(); },
    resume() { if (open && input.value) { ensureProvider(); provider?.reapply ? provider.reapply() : provider?.setQuery(input.value); } },
    // O conteúdo mudou (ex.: troca de modo da nota): refaz a busca se estiver aberta.
    refresh() { if (open && input.value) { ensureProvider(); provider?.setQuery(input.value); } },
    get isOpen() { return open; },
  };
}
