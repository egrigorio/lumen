// Utilitários de DOM e componentes de interface compartilhados (modal, toast, menu de contexto).
import { icon } from './lib/icons.js';

export const PLATFORM = (typeof window !== 'undefined' && window.lumen?.platform)
  || (typeof navigator !== 'undefined' && /Win/i.test(navigator.platform) ? 'win32' : 'darwin');
export const IS_MAC = PLATFORM === 'darwin';
export const IS_WIN = PLATFORM === 'win32';
export const isModKey = (e) => (IS_MAC ? e.metaKey : e.ctrlKey);
export function fmtShortcut(label) {
  if (IS_MAC || typeof label !== 'string' || !label) return label;
  return label
    .replace(/⌥⌘/g, 'Ctrl+Alt+')
    .replace(/⌘⌥/g, 'Ctrl+Alt+')
    .replace(/⇧⌘/g, 'Ctrl+Shift+')
    .replace(/⌘⇧/g, 'Ctrl+Shift+')
    .replace(/⌘/g, 'Ctrl+')
    .replace(/⌥/g, 'Alt+')
    .replace(/⇧/g, 'Shift+')
    .replace(/↩/g, 'Enter');
}

export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'html') el.innerHTML = v;
      else if (k === 'title' && typeof v === 'string') el.title = fmtShortcut(v);
      else if (k === 'style' && typeof v === 'object') {
        // Propriedades personalizadas (--x) só são aceitas via setProperty.
        for (const [prop, val] of Object.entries(v)) { if (prop.startsWith('--')) el.style.setProperty(prop, val); else el.style[prop] = val; }
      }
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k in el && k !== 'list') { try { el[k] = v; } catch { el.setAttribute(k, v); } }
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  append(el, children);
  return el;
}

export function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export function clear(el) {
  el.replaceChildren();
  return el;
}

export const ico = (name, size = 16, cls = '') => h('span', { class: `ico ${cls}`, html: icon(name, size) });

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function debounce(fn, ms) {
  let t;
  const wrapped = (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
  wrapped.cancel = () => clearTimeout(t);
  wrapped.flush = (...args) => { clearTimeout(t); fn(...args); };
  return wrapped;
}

export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

export function dayKey(t = Date.now()) {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function formatDuration(seconds) {
  const s = Math.round(seconds || 0);
  if (s === 0) return '0 min';
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const hrs = Math.floor(m / 60);
  const rem = m % 60;
  return rem ? `${hrs} h ${rem} min` : `${hrs} h`;
}

export function relativeTime(t) {
  const diff = Date.now() - t;
  const min = Math.round(diff / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const hrs = Math.round(min / 60);
  if (hrs < 24) return `${hrs} h ago`;
  const days = Math.round(hrs / 24);
  if (days === 1) return 'yesterday';
  if (days < 30) return `${days} days ago`;
  return new Date(t).toLocaleDateString('en-US', { day: 'numeric', month: 'short' });
}

const normPath = (p) => String(p || '').replace(/\\/g, '/');
export const baseName = (p) => { const n = normPath(p); return n.slice(n.lastIndexOf('/') + 1); };
export const dirName = (p) => { const n = normPath(p); return n.includes('/') ? n.slice(0, n.lastIndexOf('/')) : ''; };
export const stripExt = (n) => n.replace(/\.[^./]+$/, '');
export const isExternalPath = (p) => typeof p === 'string' && (p.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(p) || p.startsWith('\\\\'));
const encodeExtPath = (p) => `/${normPath(p).replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/')}`;
export const vaultUrl = (p) => (isExternalPath(p)
  ? `lumen://ext${encodeExtPath(p)}`
  : `lumen://vault/${normPath(p).split('/').map(encodeURIComponent).join('/')}`);
export const zipUrl = (p, entry) => (isExternalPath(p)
  ? `lumen://zip${encodeExtPath(p)}?ext=1&entry=${encodeURIComponent(entry)}`
  : `lumen://zip/${normPath(p).split('/').map(encodeURIComponent).join('/')}?entry=${encodeURIComponent(entry)}`);

// ---------- Toasts ----------
export function toast(message, { kind = 'info', action, timeout = 3200 } = {}) {
  const root = document.getElementById('toasts');
  const el = h('div', { class: `toast ${kind}` }, h('span', null, message));
  if (action) {
    el.append(h('button', { class: 'toast-action', onClick: () => { action.run(); el.remove(); } }, action.label));
  }
  root.append(el);
  setTimeout(() => { el.classList.add('leaving'); setTimeout(() => el.remove(), 220); }, timeout);
}

// ---------- Modais ----------
export function modal({ title, body, footer, width = 480, onClose, dismissable = true }) {
  const root = document.getElementById('modals');
  const previouslyFocused = document.activeElement;
  const close = (result) => {
    document.removeEventListener('keydown', onKey, true);
    backdrop.remove();
    if (previouslyFocused && previouslyFocused.focus) previouslyFocused.focus();
    if (onClose) onClose(result);
  };
  const onKey = (e) => {
    if (e.key === 'Escape' && dismissable && root.lastElementChild === backdrop) { e.stopPropagation(); close(); }
  };
  const box = h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', style: { width: `${width}px` } },
    title && h('div', { class: 'modal-header' }, h('h2', null, title)),
    h('div', { class: 'modal-body' }, body),
    footer && h('div', { class: 'modal-footer' }, footer));
  const backdrop = h('div', { class: 'modal-backdrop', onMousedown: (e) => { if (e.target === backdrop && dismissable) close(); } }, box);
  document.addEventListener('keydown', onKey, true);
  root.append(backdrop);
  const focusable = box.querySelector('[autofocus], input, textarea, select, button.primary');
  if (focusable) setTimeout(() => focusable.focus(), 0);
  return { close, el: box };
}

export function confirmDialog({ title, message, confirmLabel = 'Confirm', danger = false }) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    const m = modal({
      title,
      width: 400,
      body: h('p', { class: 'muted' }, message),
      footer: [
        h('button', { class: 'btn', onClick: () => { finish(false); m.close(); } }, 'Cancel'),
        h('button', { class: `btn primary ${danger ? 'danger' : ''}`, onClick: () => { finish(true); m.close(); } }, confirmLabel),
      ],
      onClose: () => finish(false),
    });
  });
}

export function promptDialog({ title, label, value = '', placeholder = '', confirmLabel = 'Create' }) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    const input = h('input', { class: 'input', value, placeholder, autofocus: true });
    const submit = () => { const v = input.value.trim(); if (v) { finish(v); m.close(); } };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
    const m = modal({
      title,
      width: 400,
      body: h('label', { class: 'field' }, label && h('span', null, label), input),
      footer: [
        h('button', { class: 'btn', onClick: () => { finish(null); m.close(); } }, 'Cancel'),
        h('button', { class: 'btn primary', onClick: submit }, confirmLabel),
      ],
      onClose: () => finish(null),
    });
    setTimeout(() => input.select(), 0);
  });
}

// ---------- Menu de contexto ----------
export function contextMenu(event, items) {
  event.preventDefault();
  document.querySelectorAll('.ctx-menu').forEach((m) => m.remove());
  const menu = h('div', { class: 'ctx-menu', role: 'menu' });
  for (const item of items.filter(Boolean)) {
    if (item === '-') { menu.append(h('div', { class: 'ctx-sep' })); continue; }
    menu.append(h('button', {
      class: `ctx-item ${item.danger ? 'danger' : ''}`,
      role: 'menuitem',
      onClick: () => { menu.remove(); item.run(); },
    }, item.icon && ico(item.icon, 14), h('span', null, item.label)));
  }
  document.body.append(menu);
  const { innerWidth: W, innerHeight: H } = window;
  const r = menu.getBoundingClientRect();
  menu.style.left = `${Math.min(event.clientX, W - r.width - 8)}px`;
  menu.style.top = `${Math.min(event.clientY, H - r.height - 8)}px`;
  const dismiss = (e) => {
    if (e.type === 'keydown' && e.key !== 'Escape') return;
    if (e.type === 'mousedown' && menu.contains(e.target)) return;
    menu.remove();
    document.removeEventListener('mousedown', dismiss, true);
    document.removeEventListener('keydown', dismiss, true);
    window.removeEventListener('blur', dismiss);
  };
  setTimeout(() => {
    document.addEventListener('mousedown', dismiss, true);
    document.addEventListener('keydown', dismiss, true);
    window.addEventListener('blur', dismiss);
  }, 0);
}

export function emptyState(iconName, title, text, action) {
  return h('div', { class: 'empty' }, ico(iconName, 34), h('h3', null, title), text && h('p', null, text), action);
}

export function segmented(options, value, onChange) {
  const el = h('div', { class: 'segmented', role: 'tablist' });
  const render = (current) => {
    clear(el);
    for (const o of options) {
      el.append(h('button', {
        class: o.value === current ? 'active' : '',
        role: 'tab',
        title: o.title || '',
        'aria-selected': String(o.value === current),
        onClick: () => { render(o.value); onChange(o.value); },
      }, o.icon && ico(o.icon, 14), o.label));
    }
  };
  render(value);
  el.setValue = render;
  return el;
}
