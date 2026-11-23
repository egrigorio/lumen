// Modo de seleção de área com o cursor sobre qualquer visualização de arquivo.
// Captura um recorte visual PNG e extrai texto + localização estrutural para enviar ao Assistente,
// com suporte à restrição da atuação da IA à zona selecionada.
import { h, ico, uid } from './dom.js';
import { normalizeRect, clampRect, rectsIntersect, formatRangeLabel } from './lib/area-zone.js';

const api = window.lumen;
const MIN_SIZE_PX = 12;
const SKIP_DOM = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'INPUT', 'SELECT', 'NOSCRIPT']);

function formatClock(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const h2 = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  return h2
    ? `${h2}:${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`
    : `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

function findScrollableParent(el, boundary) {
  for (let n = el && boundary.contains(el) ? el : boundary; n && n !== boundary.parentElement; n = n.parentElement) {
    const cs = getComputedStyle(n);
    const canY = /(auto|scroll)/.test(cs.overflowY) && n.scrollHeight > n.clientHeight;
    const canX = /(auto|scroll)/.test(cs.overflowX) && n.scrollWidth > n.clientWidth;
    if (canY || canX) return n;
  }
  return boundary;
}

/**
 * Descobre o intervalo de linhas (1-based) de uma `<textarea>` que interceptam `viewportRect`.
 */
export function extractTextareaLines(textarea, viewportRect) {
  const tr = textarea.getBoundingClientRect();
  const hit = clampRect(viewportRect, tr);
  if (hit.width < 2 || hit.height < 2) return null;

  const cs = getComputedStyle(textarea);
  const mirror = document.createElement('div');
  Object.assign(mirror.style, {
    position: 'fixed',
    visibility: 'hidden',
    pointerEvents: 'none',
    top: `${tr.top - textarea.scrollTop}px`,
    left: `${tr.left - textarea.scrollLeft}px`,
    width: `${textarea.clientWidth}px`,
    boxSizing: cs.boxSizing,
    padding: cs.padding,
    border: cs.border,
    font: cs.font,
    lineHeight: cs.lineHeight,
    letterSpacing: cs.letterSpacing,
    tabSize: cs.tabSize,
    whiteSpace: 'pre-wrap',
    overflowWrap: 'break-word',
  });

  const lines = textarea.value.replace(/\r\n?/g, '\n').split('\n');
  const rows = [];
  for (let i = 0; i < lines.length; i++) {
    const row = document.createElement('div');
    row.textContent = lines[i] || '\u200b';
    mirror.append(row);
    rows.push(row);
  }
  document.body.append(mirror);
  let from = Infinity;
  let to = 0;
  try {
    for (let i = 0; i < rows.length; i++) {
      const rr = rows[i].getBoundingClientRect();
      if (rr.bottom >= hit.top + 1 && rr.top <= hit.bottom - 1) {
        if (i + 1 < from) from = i + 1;
        if (i + 1 > to) to = i + 1;
      }
    }
  } finally {
    mirror.remove();
  }
  if (!to || from > to) return null;
  const label = from === to ? `Linha ${from}` : `Linhas ${from}–${to}`;
  return {
    label,
    scopeDetail: `${label} do editor`,
    text: lines.slice(from - 1, to).join('\n'),
    zone: { kind: 'lines', from, to },
  };
}

function extractCodeView(codeView, viewportRect) {
  const spans = [...codeView.querySelectorAll('.code-gutter span[data-n]')];
  if (!spans.length) return null;
  let from = Infinity;
  let to = 0;
  for (const s of spans) {
    const r = s.getBoundingClientRect();
    if (r.height <= 0) continue;
    if (r.bottom >= viewportRect.top + 1 && r.top <= viewportRect.bottom - 1) {
      const n = Number(s.dataset.n);
      if (n < from) from = n;
      if (n > to) to = n;
    }
  }
  if (!to || from > to) return null;
  const code = codeView.querySelector('.code-text code, .code-text');
  const lines = (code?.textContent || '').replace(/\r\n?/g, '\n').split('\n');
  const label = from === to ? `Linha ${from}` : `Linhas ${from}–${to}`;
  return {
    label,
    scopeDetail: label,
    text: lines.slice(from - 1, to).join('\n'),
    zone: { kind: 'lines', from, to },
  };
}

/**
 * Extrai texto visível dentro de `viewportRect` caminhando pelos nós de texto do DOM.
 */
export function extractDomTextInRect(rootEl, viewportRect) {
  if (!rootEl) return '';
  const walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => {
      const p = n.parentElement;
      if (!p || SKIP_DOM.has(p.tagName) || p.closest('.find-bar, .katex-mathml, .code-gutter, .area-layer')) {
        return NodeFilter.FILTER_REJECT;
      }
      return n.data ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
    },
  });

  const blocks = [];
  let curBlock = null;
  let curParts = [];
  const flush = () => {
    const s = curParts.join('').replace(/[ \t]+/g, ' ').trim();
    if (s) blocks.push(s);
    curParts = [];
  };

  const range = document.createRange();
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    range.selectNodeContents(node);
    const allRects = [...range.getClientRects()];
    if (!allRects.some((r) => rectsIntersect(r, viewportRect))) continue;

    let chunk = '';
    const fullyInside = allRects.every((r) => r.left >= viewportRect.left - 2 && r.right <= viewportRect.right + 2 && r.top >= viewportRect.top - 2 && r.bottom <= viewportRect.bottom + 2);
    if (fullyInside) {
      chunk = node.data;
    } else {
      const tokens = node.data.match(/\S+|\s+/g) || [];
      let pos = 0;
      for (const tok of tokens) {
        const end = pos + tok.length;
        if (/\S/.test(tok)) {
          range.setStart(node, pos);
          range.setEnd(node, end);
          const rects = range.getClientRects();
          let hit = false;
          for (const r of rects) {
            if (rectsIntersect(r, viewportRect)) { hit = true; break; }
          }
          if (hit) chunk += tok;
        } else if (chunk) {
          chunk += tok;
        }
        pos = end;
      }
    }
    if (!chunk.trim()) continue;
    const blockEl = node.parentElement?.closest('p, h1, h2, h3, h4, h5, h6, li, pre, blockquote, tr, .nb-cell, .gen-card, .code-view') || node.parentElement;
    if (curBlock && blockEl !== curBlock) flush();
    curBlock = blockEl;
    curParts.push(chunk);
  }
  flush();
  return blocks.join('\n');
}

function defaultExtract(body, kind, viewportRect) {
  const ta = [...body.querySelectorAll('textarea')].find((t) => rectsIntersect(t.getBoundingClientRect(), viewportRect));
  if (ta) {
    const res = extractTextareaLines(ta, viewportRect);
    if (res) return res;
  }

  const code = [...body.querySelectorAll('.code-view')].find((c) => rectsIntersect(c.getBoundingClientRect(), viewportRect));
  if (code) {
    const res = extractCodeView(code, viewportRect);
    if (res) return res;
  }

  if (kind === 'image') {
    return { label: 'Recorte da imagem', scopeDetail: 'Recorte visual da imagem', text: '', zone: { kind: 'visual' } };
  }
  if (kind === 'video') {
    const v = body.querySelector('video');
    const t = v && Number.isFinite(v.currentTime) && v.currentTime > 0 ? ` (${formatClock(v.currentTime)})` : '';
    return { label: `Quadro do vídeo${t}`, scopeDetail: `Quadro do vídeo${t}`, text: '', zone: { kind: 'visual', time: v?.currentTime || 0 } };
  }
  if (kind === 'audio') {
    return { label: 'Área selecionada', scopeDetail: 'Área da vista de áudio', text: extractDomTextInRect(body, viewportRect), zone: { kind: 'visual' } };
  }

  const cells = [...body.querySelectorAll('.nb-cell')];
  if (cells.length) {
    const hitIdx = [];
    cells.forEach((c, idx) => { if (rectsIntersect(c.getBoundingClientRect(), viewportRect)) hitIdx.push(idx + 1); });
    const text = extractDomTextInRect(body, viewportRect);
    if (hitIdx.length) {
      const label = formatRangeLabel(hitIdx, 'Célula', 'Células');
      return { label, scopeDetail: label, text, zone: { kind: 'cells', cells: hitIdx } };
    }
  }

  const text = extractDomTextInRect(body, viewportRect);
  return {
    label: text ? 'Área selecionada' : 'Recorte visual',
    scopeDetail: text ? 'Trecho selecionado visualmente no documento' : 'Recorte visual da tela do documento',
    text,
    zone: { kind: 'generic' },
  };
}

export function createAreaSelector({ stage, body, button, path, kind, ctx, onSelect, onRestrictChange, onAsk }) {
  let mode = false;
  let current = null;
  let anchor = null; // { scroller, contentLeft, contentTop, width, height, fallbackLeft, fallbackTop }
  let dragging = null; // { pointerId, startX, startY, curX, curY }
  let dragSeq = 0;
  let disposed = false;

  const hint = h('div', { class: 'area-hint', hidden: true }, 'Arraste sobre o documento para selecionar uma área · Esc para sair');
  const badgeLabel = h('span', { class: 'area-badge-label' });
  const badgeLock = h('button', {
    type: 'button',
    class: 'area-badge-lock',
    'aria-pressed': 'false',
    'aria-label': 'Restringir IA a esta zona',
    title: 'Restringir IA a esta zona',
  }, ico('unlock', 11));
  const badgeClose = h('button', {
    type: 'button',
    class: 'area-badge-close',
    'aria-label': 'Limpar área selecionada',
    title: 'Limpar seleção',
  }, ico('x', 11));
  const badge = h('div', { class: 'area-badge', hidden: true }, badgeLabel, badgeLock, badgeClose);
  const box = h('div', { class: 'area-box', hidden: true }, badge);

  const restrictBtn = h('button', {
    type: 'button',
    class: 'area-bar-btn area-bar-restrict',
    'aria-pressed': 'false',
    title: 'Restringir a atuação da IA apenas a esta zona',
  }, ico('unlock', 13), h('span', null, 'Restringir IA a esta zona'));
  const askBtn = h('button', {
    type: 'button',
    class: 'area-bar-btn area-bar-ask',
    title: 'Abrir o assistente com esta área selecionada',
  }, ico('sparkles', 13), h('span', null, 'Perguntar'));
  const clearBtn = h('button', {
    type: 'button',
    class: 'area-bar-btn area-bar-clear',
    'aria-label': 'Limpar área selecionada',
    title: 'Limpar área selecionada',
  }, ico('x', 13));
  const bar = h('div', {
    class: 'area-bar',
    role: 'toolbar',
    focusgroup: 'toolbar wrap',
    'aria-label': 'Ações da área selecionada',
    hidden: true,
  }, restrictBtn, h('span', { class: 'area-bar-sep', role: 'separator', 'aria-orientation': 'vertical' }), askBtn, clearBtn);

  // Fallback de navegação por setas apenas onde `focusgroup` não é nativo.
  if (!('focusGroup' in HTMLElement.prototype)) {
    const items = [restrictBtn, askBtn, clearBtn];
    items.forEach((b, i) => { b.tabIndex = i ? -1 : 0; });
    bar.addEventListener('focusin', ({ target }) => {
      if (items.includes(target)) items.forEach((b) => { b.tabIndex = b === target ? 0 : -1; });
    });
    bar.addEventListener('keydown', (e) => {
      const idx = items.indexOf(document.activeElement);
      if (idx < 0) return;
      const rtl = getComputedStyle(bar).direction === 'rtl';
      let next = -1;
      if (e.key === 'ArrowRight') next = (idx + (rtl ? -1 : 1) + items.length) % items.length;
      else if (e.key === 'ArrowLeft') next = (idx + (rtl ? 1 : -1) + items.length) % items.length;
      else if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = items.length - 1;
      if (next >= 0) { e.preventDefault(); items[next].focus(); }
    });
  }

  const liveStatus = h('p', { class: 'sr-only', role: 'status', 'aria-live': 'polite' });
  const layer = h('div', { class: 'area-layer', dataset: { mode: 'off' } }, hint, box, bar);
  stage.append(layer, liveStatus);

  const announce = (msg) => { liveStatus.textContent = ''; requestAnimationFrame(() => { if (!disposed) liveStatus.textContent = msg; }); };

  function paintControls() {
    button.setAttribute('aria-pressed', String(mode));
    layer.dataset.mode = mode ? 'on' : 'off';
    hint.hidden = !(mode && !dragging && !current);
    const restricted = Boolean(current?.restricted);
    box.classList.toggle('restricted', restricted);
    box.classList.toggle('dragging', Boolean(dragging));
    restrictBtn.setAttribute('aria-pressed', String(restricted));
    badgeLock.setAttribute('aria-pressed', String(restricted));
    restrictBtn.querySelector('.ico')?.replaceWith(ico(restricted ? 'lock' : 'unlock', 13));
    badgeLock.querySelector('.ico')?.replaceWith(ico(restricted ? 'lock' : 'unlock', 11));
    badgeLock.title = restricted ? 'Remover restrição da zona' : 'Restringir IA a esta zona';
    badgeLabel.textContent = current?.label || 'Área selecionada';
  }

  function placeBar(sLeft, sTop, width, height, st) {
    const bw = bar.offsetWidth || 280;
    const bh = bar.offsetHeight || 34;
    const pad = 8;
    let top = sTop + height + pad;
    if (top + bh > st.height - pad) {
      const above = sTop - bh - pad;
      top = above >= pad ? above : Math.max(pad, Math.min(st.height - bh - pad, sTop + height - bh - pad));
    }
    const left = Math.max(pad, Math.min(st.width - bw - pad, sLeft + (width - bw) / 2));
    bar.style.left = `${left}px`;
    bar.style.top = `${top}px`;
  }

  function reposition() {
    if (disposed) return;
    if (dragging) {
      const st = stage.getBoundingClientRect();
      const r = clampRect(normalizeRect(dragging.startX, dragging.startY, dragging.curX, dragging.curY), st);
      box.hidden = false;
      badge.hidden = true;
      bar.hidden = true;
      box.style.left = `${r.left - st.left}px`;
      box.style.top = `${r.top - st.top}px`;
      box.style.width = `${r.width}px`;
      box.style.height = `${r.height}px`;
      return;
    }
    if (!current || !anchor) {
      box.hidden = true;
      badge.hidden = true;
      bar.hidden = true;
      return;
    }
    if (ctx.areaAdapter?.isVisible && !ctx.areaAdapter.isVisible(current)) {
      box.hidden = true;
      badge.hidden = true;
      bar.hidden = true;
      return;
    }
    const st = stage.getBoundingClientRect();
    if (st.width <= 0 || st.height <= 0) return;

    let sLeft;
    let sTop;
    if (anchor.scroller?.isConnected) {
      const sr = anchor.scroller.getBoundingClientRect();
      sLeft = sr.left + anchor.contentLeft - anchor.scroller.scrollLeft - st.left;
      sTop = sr.top + anchor.contentTop - anchor.scroller.scrollTop - st.top;
    } else {
      sLeft = anchor.fallbackLeft;
      sTop = anchor.fallbackTop;
    }
    const offscreen = sLeft + anchor.width < 0 || sTop + anchor.height < 0 || sLeft > st.width || sTop > st.height;
    if (offscreen) {
      box.hidden = true;
      badge.hidden = true;
      bar.hidden = true;
      return;
    }
    box.hidden = false;
    box.style.left = `${sLeft}px`;
    box.style.top = `${sTop}px`;
    box.style.width = `${anchor.width}px`;
    box.style.height = `${anchor.height}px`;
    box.classList.toggle('badge-inside', sTop < 28);
    badge.hidden = mode;
    bar.hidden = !mode;
    if (!bar.hidden) placeBar(sLeft, sTop, anchor.width, anchor.height, st);
  }

  function setMode(next) {
    const v = Boolean(next);
    if (v === mode) return;
    mode = v;
    if (!mode && dragging) dragging = null;
    paintControls();
    reposition();
    announce(mode ? 'Modo de seleção de área ativado. Arraste sobre o documento.' : 'Modo de seleção de área desativado.');
  }

  function setRestricted(on) {
    if (!current) return;
    const next = Boolean(on);
    if (current.restricted === next) return;
    current.restricted = next;
    if (current.zone) current.zone.restricted = next;
    paintControls();
    reposition();
    onRestrictChange?.(next, current);
    announce(next ? 'IA restrita à zona selecionada.' : 'Restrição de zona removida.');
  }

  function clearSelection() {
    dragSeq++;
    if (!current && !dragging) return;
    current = null;
    anchor = null;
    dragging = null;
    paintControls();
    reposition();
    onSelect?.(null);
    announce('Seleção de área removida.');
  }

  async function captureVisual(viewportRect) {
    if (!api?.captureRegion) return null;
    layer.style.visibility = 'hidden';
    const quoteBtn = document.querySelector('.quote-fab');
    const prevQuoteHidden = quoteBtn ? quoteBtn.hidden : true;
    if (quoteBtn) quoteBtn.hidden = true;
    try {
      await new Promise((r) => {
        let done = false;
        const go = () => { if (!done) { done = true; r(); } };
        const t = setTimeout(go, 60);
        requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(t); go(); }));
      });
      const res = await api.captureRegion({
        x: viewportRect.left,
        y: viewportRect.top,
        width: viewportRect.width,
        height: viewportRect.height,
      });
      return { ...res, dataUrl: `data:${res.mimeType || 'image/png'};base64,${res.data}` };
    } catch {
      return null;
    } finally {
      layer.style.visibility = '';
      if (quoteBtn && !prevQuoteHidden) quoteBtn.hidden = false;
    }
  }

  async function finishDrag(rect) {
    const mySeq = ++dragSeq;
    const st = stage.getBoundingClientRect();
    const clamped = clampRect(rect, st);
    if (clamped.width < MIN_SIZE_PX || clamped.height < MIN_SIZE_PX) {
      paintControls();
      reposition();
      return;
    }

    layer.style.pointerEvents = 'none';
    const cx = clamped.left + clamped.width / 2;
    const cy = clamped.top + clamped.height / 2;
    const centerEl = document.elementFromPoint(cx, cy);
    layer.style.pointerEvents = '';

    const scroller = findScrollableParent(centerEl, body);
    const sr = scroller.getBoundingClientRect();
    const nextAnchor = {
      scroller,
      contentLeft: clamped.left - sr.left + scroller.scrollLeft,
      contentTop: clamped.top - sr.top + scroller.scrollTop,
      width: clamped.width,
      height: clamped.height,
      fallbackLeft: clamped.left - st.left,
      fallbackTop: clamped.top - st.top,
    };

    const extracted = (ctx.areaAdapter?.extract ? ctx.areaAdapter.extract(clamped) : null) || defaultExtract(body, kind, clamped);
    const image = await captureVisual(clamped);
    if (disposed || mySeq !== dragSeq) return;

    const zone = extracted.zone ? { ...extracted.zone, restricted: false } : { kind: 'generic', restricted: false };
    current = {
      id: uid(),
      path,
      kind,
      source: path,
      label: extracted.label || 'Área selecionada',
      scopeDetail: extracted.scopeDetail || extracted.label || 'Área selecionada',
      text: extracted.text || '',
      image,
      hasImage: Boolean(image),
      restricted: false,
      zone,
    };
    anchor = nextAnchor;
    paintControls();
    reposition();
    onSelect?.(current);
    announce(`Área selecionada: ${current.label}.`);
  }

  // ----- Eventos -----
  button.addEventListener('click', () => setMode(!mode));
  restrictBtn.addEventListener('click', (e) => { e.stopPropagation(); setRestricted(!current?.restricted); });
  badgeLock.addEventListener('click', (e) => { e.stopPropagation(); setRestricted(!current?.restricted); });
  askBtn.addEventListener('click', (e) => { e.stopPropagation(); setMode(false); onAsk?.(); });
  clearBtn.addEventListener('click', (e) => { e.stopPropagation(); clearSelection(); });
  badgeClose.addEventListener('click', (e) => { e.stopPropagation(); clearSelection(); });
  badgeLabel.addEventListener('click', (e) => { e.stopPropagation(); setMode(true); });

  layer.addEventListener('wheel', (e) => {
    if (!mode) return;
    layer.style.pointerEvents = 'none';
    const under = document.elementFromPoint(e.clientX, e.clientY);
    layer.style.pointerEvents = '';
    if (e.ctrlKey) {
      if (under && !layer.contains(under)) {
        e.preventDefault();
        under.dispatchEvent(new WheelEvent('wheel', {
          deltaX: e.deltaX, deltaY: e.deltaY, deltaMode: e.deltaMode,
          clientX: e.clientX, clientY: e.clientY, ctrlKey: true, bubbles: true, cancelable: true,
        }));
      }
      return;
    }
    const scroller = findScrollableParent(under, body);
    if (scroller) {
      e.preventDefault();
      scroller.scrollBy({ left: e.deltaX, top: e.deltaY, behavior: 'auto' });
    }
  }, { passive: false });

  layer.addEventListener('pointerdown', (e) => {
    if (!mode || e.button !== 0) return;
    if (e.target.closest('.area-bar, .area-badge')) return;
    e.preventDefault();
    dragSeq++;
    dragging = { pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, curX: e.clientX, curY: e.clientY };
    try { layer.setPointerCapture(e.pointerId); } catch {}
    paintControls();
    reposition();
  });

  layer.addEventListener('pointermove', (e) => {
    if (!dragging || e.pointerId !== dragging.pointerId) return;
    dragging.curX = e.clientX;
    dragging.curY = e.clientY;
    reposition();
  });

  const onPointerUp = (e) => {
    if (!dragging || e.pointerId !== dragging.pointerId) return;
    const rect = normalizeRect(dragging.startX, dragging.startY, dragging.curX, dragging.curY);
    dragging = null;
    try { layer.releasePointerCapture(e.pointerId); } catch {}
    finishDrag(rect);
  };
  layer.addEventListener('pointerup', onPointerUp);
  layer.addEventListener('pointercancel', onPointerUp);

  const onKeyDown = (e) => {
    if (!mode || e.key !== 'Escape') return;
    if (document.querySelector('#modals .modal-backdrop, .palette-backdrop, .ctx-menu')) return;
    const isShown = stage.isConnected && getComputedStyle(stage).visibility !== 'hidden' && !stage.closest('.is-hidden');
    if (!isShown) return;
    e.preventDefault();
    e.stopPropagation();
    setMode(false);
  };
  document.addEventListener('keydown', onKeyDown);

  const onScroll = () => reposition();
  body.addEventListener('scroll', onScroll, { capture: true, passive: true });
  const ro = new ResizeObserver(() => reposition());
  ro.observe(stage);
  ctx.onAreaLayoutChange = () => reposition();

  paintControls();

  return {
    toggleMode: () => setMode(!mode),
    setMode,
    setRestricted,
    clear: clearSelection,
    getSelection: () => current,
    reveal() {
      if (!current) return;
      if (ctx.areaAdapter?.jumpTo) {
        ctx.areaAdapter.jumpTo(current);
        reposition();
        return;
      }
      if (anchor?.scroller?.isConnected) {
        const sr = anchor.scroller.getBoundingClientRect();
        const targetTop = Math.max(0, anchor.contentTop - sr.height / 4);
        anchor.scroller.scrollTo({ top: targetTop, behavior: 'smooth' });
      }
    },
    refreshContext() {
      if (!current || !ctx.areaAdapter?.refresh) return;
      const updated = ctx.areaAdapter.refresh(current);
      if (updated) {
        if (updated.text !== undefined) current.text = updated.text;
        if (updated.label !== undefined) current.label = updated.label;
        if (updated.scopeDetail !== undefined) current.scopeDetail = updated.scopeDetail;
        paintControls();
      }
    },
    onHide() {
      if (dragging) { dragging = null; paintControls(); reposition(); }
    },
    onShow() {
      reposition();
    },
    dispose() {
      disposed = true;
      document.removeEventListener('keydown', onKeyDown);
      body.removeEventListener('scroll', onScroll, { capture: true });
      ro.disconnect();
      layer.remove();
      liveStatus.remove();
    },
  };
}
