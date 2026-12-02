// Painel lateral retrátil `#web-dock` que hospeda o `WebContentsView` acoplado do assistente.
// Sincroniza os bounds do `#web-dock-viewport` via ResizeObserver + IPC `web:setDockBounds`.
import { h, clear, ico } from './dom.js';

const api = window.lumen;

function parseHost(rawUrl) {
  try {
    const u = new URL(String(rawUrl || ''));
    return {
      host: u.hostname.replace(/^www\./, ''),
      secure: u.protocol === 'https:',
    };
  } catch {
    return { host: String(rawUrl || '').slice(0, 40) || 'Navegador', secure: false };
  }
}

export function createWebDock() {
  let state = {
    visible: false,
    mode: 'agent',
    tabId: null,
    url: '',
    title: '',
    action: '',
    canGoBack: false,
    hasTab: false,
  };

  const backBtn = h('button', {
    type: 'button',
    class: 'icon-btn tiny',
    title: 'Voltar',
    'aria-label': 'Voltar página',
    onClick: () => api.web?.dockBack?.(),
  }, ico('chevron-left', 14));

  const reloadBtn = h('button', {
    type: 'button',
    class: 'icon-btn tiny',
    title: 'Recarregar',
    'aria-label': 'Recarregar página',
    onClick: () => api.web?.dockReload?.(),
  }, ico('refresh', 14));

  const urlEl = h('span', { class: 'web-dock-url' });
  const statusEl = h('div', { class: 'web-dock-status' });

  const hideBtn = h('button', {
    type: 'button',
    class: 'icon-btn tiny',
    title: 'Ocultar navegador',
    'aria-label': 'Ocultar navegador',
    onClick: () => api.web?.setDockVisible?.(false),
  }, ico('x', 14));

  const bar = h('div', { class: 'web-dock-bar' },
    h('div', { class: 'web-dock-nav' }, backBtn, reloadBtn, urlEl),
    statusEl,
    hideBtn);

  const viewport = h('div', { id: 'web-dock-viewport', class: 'web-dock-viewport' });
  const el = h('aside', {
    id: 'web-dock',
    class: 'web-dock',
    hidden: true,
    'aria-label': 'Mini-navegador acoplado',
  }, bar, viewport);

  let boundsRaf = null;
  function syncBounds() {
    if (boundsRaf) cancelAnimationFrame(boundsRaf);
    boundsRaf = requestAnimationFrame(() => {
      boundsRaf = null;
      if (!api.web?.setDockBounds) return;
      if (!state.visible || el.hidden || !el.isConnected) {
        api.web.setDockBounds({ x: 0, y: 0, width: 0, height: 0 }).catch(() => {});
        return;
      }
      const r = viewport.getBoundingClientRect();
      api.web.setDockBounds({
        x: Math.round(r.left),
        y: Math.round(r.top),
        width: Math.round(r.width),
        height: Math.round(r.height),
      }).catch(() => {});
    });
  }

  function paint() {
    const show = Boolean(state.visible && (state.hasTab || state.mode === 'takeover'));
    el.hidden = !show;
    el.classList.toggle('takeover', state.mode === 'takeover');
    document.body.classList.toggle('web-dock-open', show);

    backBtn.disabled = !state.canGoBack;
    const { host, secure } = parseHost(state.url);
    clear(urlEl).append(
      secure ? ico('lock', 11) : null,
      h('span', { class: 'web-dock-host', title: state.url || host }, host),
    );

    clear(statusEl);
    if (state.mode === 'takeover') {
      statusEl.append(
        h('span', { class: 'web-status-pill takeover' }, 'Sua vez — faça o login abaixo'),
        h('button', {
          type: 'button',
          class: 'btn primary small',
          onClick: () => api.web?.resumeTakeover?.(),
        }, 'Pronto, pode continuar'),
      );
    } else {
      statusEl.append(
        h('span', { class: 'web-status-pill agent' },
          h('span', { class: 'web-spin', 'aria-hidden': 'true' }, ico('refresh', 11)),
          h('span', null, 'Agente navegando…')),
      );
    }

    syncBounds();
  }

  if (typeof ResizeObserver === 'function') {
    const ro = new ResizeObserver(syncBounds);
    ro.observe(viewport);
  }
  window.addEventListener('resize', syncBounds);

  api.web?.onDockState?.((next) => {
    state = { ...state, ...(next || {}) };
    paint();
  });
  api.web?.dockState?.().then((initial) => {
    if (initial) {
      state = { ...state, ...initial };
      paint();
    }
  }).catch(() => {});

  return {
    el,
    getState: () => ({ ...state }),
    syncBounds,
  };
}
