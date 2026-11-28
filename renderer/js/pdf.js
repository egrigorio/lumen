// Leitor de PDF com pdf.js: páginas com texto selecionável, busca, miniaturas, marcadores por página,
// sumário do PDF no inspetor e posição de leitura guardada. As bibliotecas só carregam ao abrir o primeiro PDF.
import { h, clear, ico, debounce, segmented, contextMenu, vaultUrl, isModKey } from './dom.js';
import { fileMeta, setFileMeta } from './state.js';
import { getPosition, setPosition } from './positions.js';
import { rectsIntersect, formatRangeLabel } from './lib/area-zone.js';

const BASE = new URL('/node_modules/pdfjs-dist/', location.href).href;
const THUMB_WIDTH = 112;

let libPromise = null;
function loadLib() {
  libPromise ||= (async () => {
    const lib = await import('/node_modules/pdfjs-dist/build/pdf.mjs');
    globalThis.pdfjsLib = lib; // pdf_viewer.mjs lê a biblioteca daqui
    lib.GlobalWorkerOptions.workerSrc = `${BASE}build/pdf.worker.mjs`;
    const viewer = await import('/node_modules/pdfjs-dist/web/pdf_viewer.mjs');
    // Um só worker para todos os PDFs abertos.
    const worker = new lib.PDFWorker({ name: 'lumen-pdf' });
    return { lib, V: viewer, worker };
  })();
  libPromise.catch(() => { libPromise = null; });
  return libPromise;
}

const thumbsPref = () => { try { return localStorage.getItem('lumen.pdfThumbs') !== '0'; } catch { return true; } };
const ZOOM_PRESETS = [
  { label: 'Ajustar à largura', value: 'page-width' },
  { label: 'Página inteira', value: 'page-fit' },
  '-',
  ...[0.5, 0.75, 1, 1.25, 1.5, 2, 3].map((v) => ({ label: `${Math.round(v * 100)}%`, value: String(v) })),
];

// `opts.data` (Uint8Array): PDF já em memória (ex.: Typst compilado); sem ele, lê o arquivo do vault.
export function pdfView(body, path, ctx, opts = {}) {
  body.classList.add('flush');
  let doc = null;
  let viewer = null;
  let eventBus = null;
  let linkService = null;
  let loadingTask = null;
  let outline = null;
  let destroyed = false;
  let observer = null;
  let filter = 'all';
  let currentPage = 1;
  let findQuery = '';
  let findReport = () => {};
  const ac = new AbortController();

  const flags = () => (Array.isArray(fileMeta(path).pdfFlags) ? fileMeta(path).pdfFlags : []);
  const isFlagged = (n) => flags().includes(n);

  // ---------- Estrutura ----------
  const viewerEl = h('div', { class: 'pdfViewer' });
  const container = h('div', { class: 'pdf-container', tabindex: '-1' }, viewerEl);
  const thumbList = h('div', { class: 'pdf-thumb-list' });
  const flaggedEmpty = h('p', { class: 'pdf-thumbs-empty muted small', hidden: true }, 'Nenhuma página marcada. Use a bandeira na barra ou clique com o botão direito numa miniatura.');
  const filterCtl = segmented([
    { value: 'all', label: 'Todas' },
    { value: 'flagged', label: 'Marcadas', icon: 'flag' },
  ], filter, (v) => { filter = v; paintFlags(); });
  const layout = h('div', { class: `pdf-layout ${thumbsPref() ? '' : 'thumbs-off'}` },
    h('aside', { class: 'pdf-thumbs', 'aria-label': 'Miniaturas das páginas' }, h('div', { class: 'pdf-thumbs-head' }, filterCtl), thumbList, flaggedEmpty),
    h('div', { class: 'pdf-stage' }, container));
  body.append(layout);

  // ---------- Controles (na barra do arquivo, para não criar outra barra) ----------
  const thumbBtn = h('button', { class: 'icon-btn', title: 'Miniaturas (⌥⌘T)', 'aria-label': 'Mostrar ou ocultar miniaturas', onClick: () => toggleThumbs() }, ico('sidebar', 15));
  const pageInput = h('input', { class: 'pdf-page-input', inputmode: 'numeric', 'aria-label': 'Página atual', value: '1' });
  const pageTotal = h('span', { class: 'pdf-page-total muted' }, '/ –');
  const zoomLabel = h('button', { class: 'pdf-zoom', title: 'Zoom', onClick: (e) => contextMenu(e, ZOOM_PRESETS.map((p) => (p === '-' ? p : { label: p.label, run: () => setScale(p.value) }))) }, '–');
  const flagBtn = h('button', { class: 'icon-btn flag-btn', title: 'Marcar esta página', 'aria-label': 'Marcar esta página', onClick: () => toggleFlag(currentPage) }, ico('flag', 15));
  const controls = h('div', { class: 'pdf-controls' },
    thumbBtn,
    h('span', { class: 'pdf-sep' }),
    pageInput, pageTotal,
    h('span', { class: 'pdf-sep' }),
    h('button', { class: 'icon-btn small', title: 'Diminuir zoom (⌘−)', 'aria-label': 'Diminuir zoom', onClick: () => zoom(-1) }, ico('minus', 14)),
    zoomLabel,
    h('button', { class: 'icon-btn small', title: 'Aumentar zoom (⌘+)', 'aria-label': 'Aumentar zoom', onClick: () => zoom(1) }, ico('plus', 14)),
    h('span', { class: 'pdf-sep' }),
    flagBtn);
  ctx.actions.prepend(controls);

  pageInput.addEventListener('focus', () => pageInput.select());
  pageInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { goTo(Number.parseInt(pageInput.value, 10)); container.focus({ preventScroll: true }); }
    else if (e.key === 'Escape') { pageInput.value = String(currentPage); container.focus({ preventScroll: true }); }
  });
  pageInput.addEventListener('blur', () => { pageInput.value = String(currentPage); });

  function goTo(n) {
    if (!viewer || !Number.isFinite(n)) return;
    viewer.currentPageNumber = Math.min(doc.numPages, Math.max(1, n));
  }
  function setScale(value) { if (viewer) viewer.currentScaleValue = value; }
  function zoom(steps) { if (viewer) viewer.updateScale({ steps }); }

  function toggleThumbs(force) {
    const on = force ?? layout.classList.contains('thumbs-off');
    layout.classList.toggle('thumbs-off', !on);
    thumbBtn.classList.toggle('on', on);
    try { localStorage.setItem('lumen.pdfThumbs', on ? '1' : '0'); } catch {}
    if (on) thumbList.querySelector('.pdf-thumb.current')?.scrollIntoView({ block: 'center' });
  }
  thumbBtn.classList.toggle('on', thumbsPref());

  // ⌘+ / ⌘− / ⌘0 e pinça no trackpad (chega como ctrl+roda).
  layout.addEventListener('keydown', (e) => {
    if (!isModKey(e) || e.target === pageInput) return;
    if (e.key === '=' || e.key === '+') { e.preventDefault(); zoom(1); }
    else if (e.key === '-') { e.preventDefault(); zoom(-1); }
    else if (e.key === '0') { e.preventDefault(); setScale('page-width'); }
  });
  container.addEventListener('wheel', (e) => {
    if (!e.ctrlKey || !viewer) return;
    e.preventDefault();
    viewer.updateScale({ drawingDelay: 400, scaleFactor: Math.exp(-e.deltaY / 100), origin: [e.clientX, e.clientY] });
  }, { passive: false, signal: ac.signal });

  // ---------- Marcadores ----------
  function toggleFlag(n) {
    const set = new Set(flags());
    if (set.has(n)) set.delete(n); else set.add(n);
    setFileMeta(path, { pdfFlags: [...set].sort((a, b) => a - b) });
    paintFlags();
    ctx.repaintInspector?.();
  }

  function paintFlags() {
    const list = flags();
    for (const item of thumbList.children) item.classList.toggle('flagged', list.includes(Number(item.dataset.page)));
    thumbList.classList.toggle('only-flagged', filter === 'flagged');
    flaggedEmpty.hidden = !(filter === 'flagged' && list.length === 0);
    const on = list.includes(currentPage);
    flagBtn.classList.toggle('on', on);
    clear(flagBtn).append(ico(on ? 'flag-filled' : 'flag', 15));
    flagBtn.title = on ? 'Remover marcador desta página' : 'Marcar esta página';
  }

  function paintPage(n) {
    currentPage = n;
    if (document.activeElement !== pageInput) pageInput.value = String(n);
    const prev = thumbList.querySelector('.pdf-thumb.current');
    const item = thumbList.children[n - 1];
    if (prev !== item) {
      prev?.classList.remove('current');
      item?.classList.add('current');
      if (item && !layout.classList.contains('thumbs-off')) item.scrollIntoView({ block: 'nearest' });
    }
    paintFlags();
  }

  function paintZoom() {
    if (viewer) zoomLabel.textContent = `${Math.round(viewer.currentScale * 100)}%`;
  }

  // ---------- Miniaturas (desenhadas sob demanda, uma de cada vez) ----------
  const queue = [];
  let drawing = false;
  async function drainQueue() {
    if (drawing) return;
    drawing = true;
    while (queue.length && !destroyed) {
      const item = queue.shift();
      if (item.dataset.drawn) continue;
      item.dataset.drawn = '1';
      try {
        const page = await doc.getPage(Number(item.dataset.page));
        const base = page.getViewport({ scale: 1 });
        const scale = (THUMB_WIDTH / base.width) * (window.devicePixelRatio || 1);
        const viewport = page.getViewport({ scale });
        const canvas = h('canvas', { width: Math.floor(viewport.width), height: Math.floor(viewport.height) });
        await page.render({ canvasContext: canvas.getContext('2d'), canvas, viewport, annotationMode: 0 }).promise;
        if (destroyed) break;
        item.querySelector('.pdf-thumb-img').replaceChildren(canvas);
      } catch (err) {
        if (!destroyed) console.warn('Miniatura', err);
      }
    }
    drawing = false;
  }

  async function buildThumbs() {
    const first = await doc.getPage(1);
    const vp = first.getViewport({ scale: 1 });
    const ratio = `${vp.width} / ${vp.height}`;
    observer = new IntersectionObserver((entries) => {
      for (const en of entries) {
        if (en.isIntersecting && !en.target.dataset.drawn) queue.push(en.target);
      }
      drainQueue();
    }, { root: thumbList, rootMargin: '600px 0px' });
    const frag = document.createDocumentFragment();
    for (let i = 1; i <= doc.numPages; i++) {
      const item = h('div', {
        class: 'pdf-thumb', role: 'button', tabindex: '0', 'data-page': String(i), title: `Página ${i}`,
        onClick: () => goTo(i),
        onKeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); goTo(i); } },
        onContextmenu: (e) => contextMenu(e, [
          { label: isFlagged(i) ? 'Remover marcador' : 'Marcar página', run: () => toggleFlag(i) },
          { label: `Ir para a página ${i}`, run: () => goTo(i) },
        ]),
      },
      h('div', { class: 'pdf-thumb-img', style: { aspectRatio: ratio } }),
      h('div', { class: 'pdf-thumb-foot' },
        h('span', { class: 'pdf-thumb-num' }, String(i)),
        h('button', { class: 'pdf-thumb-flag', title: 'Marcar/desmarcar', 'aria-label': `Marcar página ${i}`, onClick: (e) => { e.stopPropagation(); toggleFlag(i); } }, ico('flag-filled', 11))));
      frag.append(item);
      observer.observe(item);
    }
    thumbList.replaceChildren(frag);
    paintPage(currentPage);
  }

  // ---------- Posição ----------
  const savePos = debounce((location) => {
    if (!location || destroyed) return;
    setPosition(path, { page: location.pageNumber, top: location.top, left: location.left, scale: String(viewer.currentScaleValue) });
  }, 300);

  function restore() {
    const pos = getPosition(path);
    viewer.currentScaleValue = pos?.scale || 'page-width';
    if (pos?.page > 1 || pos?.top) {
      viewer.scrollPageIntoView({ pageNumber: Math.min(pos.page || 1, doc.numPages), destArray: [null, { name: 'XYZ' }, pos.left ?? null, pos.top ?? null, null], allowNegativeOffset: true });
    }
    paintPage(viewer.currentPageNumber);
    paintZoom();
  }

  // ---------- Busca ----------
  const dispatchFind = (type, query, previous = false) => eventBus?.dispatch('find', {
    source: null, type, query, caseSensitive: false, entireWord: false, highlightAll: true, findPrevious: previous, matchDiacritics: false,
  });
  const findProvider = {
    setQuery(q) {
      findQuery = q;
      if (!q) { eventBus?.dispatch('findbarclose', { source: null }); findReport({ current: 0, total: 0 }); return; }
      dispatchFind('', q);
    },
    step(dir) { if (findQuery) dispatchFind('again', findQuery, dir < 0); },
    clear() { eventBus?.dispatch('findbarclose', { source: null }); },
    reapply() { if (findQuery) dispatchFind('', findQuery); },
  };

  // ---------- Carregamento ----------
  const ready = (async () => {
    const { lib, V, worker } = await loadLib();
    let data = opts.data;
    if (!data) {
      const res = await fetch(vaultUrl(path));
      if (!res.ok) throw new Error(`Não foi possível ler o PDF (${res.status}).`);
      data = new Uint8Array(await res.arrayBuffer());
    }
    if (destroyed) return;
    loadingTask = lib.getDocument({
      data, worker, isEvalSupported: false, enableXfa: false,
      cMapUrl: `${BASE}cmaps/`, cMapPacked: true, standardFontDataUrl: `${BASE}standard_fonts/`, wasmUrl: `${BASE}wasm/`, iccUrl: `${BASE}iccs/`,
    });
    doc = await loadingTask.promise;
    if (destroyed) return;

    eventBus = new V.EventBus();
    linkService = new V.PDFLinkService({ eventBus, externalLinkTarget: V.LinkTarget.BLANK });
    const findController = new V.PDFFindController({ eventBus, linkService });
    viewer = new V.PDFViewer({
      container, viewer: viewerEl, eventBus, linkService, findController, abortSignal: ac.signal,
      annotationEditorMode: lib.AnnotationEditorType.DISABLE,
    });
    linkService.setViewer(viewer);
    eventBus.on('pagesinit', restore);
    eventBus.on('pagechanging', ({ pageNumber }) => paintPage(pageNumber));
    eventBus.on('scalechanging', paintZoom);
    eventBus.on('updateviewarea', ({ location }) => savePos(location));
    eventBus.on('updatefindmatchescount', ({ matchesCount }) => findReport(matchesCount));
    eventBus.on('updatefindcontrolstate', ({ state, matchesCount }) => {
      if (state === V.FindState.PENDING) findReport({ pending: true });
      else findReport(matchesCount);
    });
    // O pdf.js não reajusta o zoom sozinho quando o espaço muda (ex.: dividir a tela).
    const refit = debounce(() => {
      const v = viewer?.currentScaleValue;
      if (v === 'page-width' || v === 'page-fit' || v === 'auto') viewer.currentScaleValue = v;
    }, 120);
    const ro = new ResizeObserver(() => { if (container.clientWidth > 0) refit(); });
    ro.observe(container);
    ac.signal.addEventListener('abort', () => ro.disconnect());
    viewer.setDocument(doc);
    linkService.setDocument(doc);
    pageTotal.textContent = `/ ${doc.numPages}`;
    pageInput.style.width = `${String(doc.numPages).length + 1.6}ch`;
    if (findQuery) findProvider.reapply();
    await buildThumbs();
    outline = await doc.getOutline().catch(() => null);
    ctx.repaintInspector?.();
  })();
  ready.catch(() => {}); // o erro é mostrado por quem chama (viewer.js)

  // ---------- Inspetor ----------
  function outlineTree(items, depth = 0, budget = { left: 400 }) {
    return items.flatMap((item) => {
      if (budget.left-- <= 0) return [];
      return [
        h('button', { class: 'outline-item', style: { paddingLeft: `${depth * 12 + 6}px` }, title: item.title, onClick: () => item.dest && linkService?.goToDestination(item.dest) }, item.title),
        ...(depth < 3 && item.items?.length ? outlineTree(item.items, depth + 1, budget) : []),
      ];
    });
  }
  function inspectorSections(section) {
    const list = flags();
    const out = [section('Páginas marcadas', list.length
      ? h('div', { class: 'insp-links' }, list.map((n) => h('button', { class: `link-row ${n === currentPage ? 'current' : ''}`, onClick: () => goTo(n) },
        ico('flag-filled', 13), h('span', null, `Página ${n}`),
        h('span', { class: 'link-row-x', role: 'button', title: 'Remover marcador', 'aria-label': `Remover marcador da página ${n}`, onClick: (e) => { e.stopPropagation(); toggleFlag(n); } }, ico('x', 11)))))
      : h('p', { class: 'muted small' }, 'Marque páginas com a bandeira da barra (ou clique direito numa miniatura) para voltar a elas depois.'))];
    if (outline?.length) out.push(section('Sumário do PDF', h('div', { class: 'outline' }, outlineTree(outline))));
    return out;
  }

  const areaAdapter = {
    extract(rect) {
      const pages = [...viewerEl.querySelectorAll('.page[data-page-number]')].filter((p) => rectsIntersect(p.getBoundingClientRect(), rect));
      if (!pages.length) return null;
      const pageNums = pages.map((p) => Number(p.dataset.pageNumber)).filter((n) => n > 0);
      const lines = [];
      for (const p of pages) {
        const pNum = Number(p.dataset.pageNumber);
        const textLayer = p.querySelector('.textLayer');
        if (!textLayer) continue;
        const items = [];
        for (const span of textLayer.querySelectorAll('span')) {
          if (!span.textContent?.trim()) continue;
          const sr = span.getBoundingClientRect();
          if (sr.width <= 0 || sr.height <= 0 || !rectsIntersect(sr, rect)) continue;
          items.push({ top: sr.top, left: sr.left, text: span.textContent });
        }
        if (!items.length) continue;
        items.sort((a, b) => (Math.abs(a.top - b.top) > 4 ? a.top - b.top : a.left - b.left));
        const pLines = [];
        let curTop = null;
        let curRow = [];
        for (const it of items) {
          if (curTop !== null && Math.abs(it.top - curTop) > 5) {
            pLines.push(curRow.join(' ').replace(/\s+/g, ' ').trim());
            curRow = [];
            curTop = it.top;
          } else if (curTop === null) {
            curTop = it.top;
          }
          curRow.push(it.text);
        }
        if (curRow.length) pLines.push(curRow.join(' ').replace(/\s+/g, ' ').trim());
        const joined = pLines.filter(Boolean).join('\n');
        if (joined) lines.push(pages.length > 1 ? `[Página ${pNum}]\n${joined}` : joined);
      }
      const label = formatRangeLabel(pageNums, 'Página', 'Páginas') || 'Área no PDF';
      return {
        label,
        scopeDetail: label,
        text: lines.join('\n\n'),
        zone: { kind: 'pdf', pages: pageNums },
      };
    },
  };
  ctx.areaAdapter = areaAdapter;

  return {
    ready,
    findProvider: (report) => { findReport = report; return findProvider; },
    toggleThumbs: () => toggleThumbs(),
    zoom: (dir) => { if (dir === 'in') zoom(1); else if (dir === 'out') zoom(-1); else setScale('page-width'); return true; },
    inspectorSections,
    focus: () => container.focus({ preventScroll: true }),
    cleanup() {
      if (ctx.areaAdapter === areaAdapter) ctx.areaAdapter = null;
      if (viewer?._location) savePos.flush(viewer._location); else savePos.cancel();
      destroyed = true;
      ac.abort();
      observer?.disconnect();
      try { viewer?.setDocument(null); } catch {}
      loadingTask?.destroy();
      // A vista do Typst troca o PDF sem destruir a aba: tira a barra e o layout deste.
      controls.remove();
      layout.remove();
      body.classList.remove('flush');
    },
  };
}
