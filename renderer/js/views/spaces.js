// Tela inicial de Espaços: exibe linhas por modo (Estudo, Trabalho, …) e permite abrir ou adicionar pastas.
import { h, clear, ico, toast, contextMenu, promptDialog, confirmDialog, baseName } from '../dom.js';
import { state, on, spaces, addSpace, updateSpace, removeSpace } from '../state.js';
import { MODE_LIST, shortenHomePath } from '../lib/modes.js';
import { openSettings } from './settings.js';

const api = window.lumen;

async function pickNewSpace(mode) {
  const dir = await api.vault.choose({ title: mode.chooseTitle, message: mode.chooseMessage });
  if (!dir) return null;
  const dup = spaces(mode.id).find((s) => s.path === dir);
  if (dup) {
    toast(`"${dup.name}" is already in ${mode.label}.`, { kind: 'info' });
    return dup;
  }
  const space = addSpace({ mode: mode.id, name: baseName(dir) || mode.label, path: dir });
  toast(`Space "${space.name}" added to ${mode.label}.`, { kind: 'success' });
  return space;
}

function spaceMenu(event, space, mode, onEnterSpace) {
  contextMenu(event, [
    { label: 'Open space', icon: mode.icon, run: () => onEnterSpace(space.id) },
    '-',
    {
      label: 'Rename…',
      icon: 'edit',
      run: async () => {
        const next = await promptDialog({
          title: 'Rename space',
          label: `Name in ${mode.label}`,
          value: space.name,
          placeholder: 'Space name',
          confirmLabel: 'Save',
        });
        if (next && next !== space.name) updateSpace(space.id, { name: next });
      },
    },
    {
      label: 'Change folder…',
      icon: 'folder-open',
      run: async () => {
        const dir = await api.vault.choose({ title: mode.chooseTitle, message: mode.chooseMessage });
        if (dir) updateSpace(space.id, { path: dir });
      },
    },
    {
      label: 'Reveal in Finder',
      icon: 'external',
      run: () => api.spaces.reveal(space.path).catch((err) => toast(err.message, { kind: 'error' })),
    },
    '-',
    {
      label: 'Remove from Lumen',
      icon: 'trash',
      danger: true,
      run: async () => {
        const ok = await confirmDialog({
          title: `Remove "${space.name}"?`,
          message: 'The space will be removed from Lumen, but the files in your folder will remain untouched.',
          confirmLabel: 'Remove',
          danger: true,
        });
        if (ok) removeSpace(space.id);
      },
    },
  ]);
}

function spaceCard(space, mode, onEnterSpace) {
  const moreBtn = h('button', {
    class: 'icon-btn tiny space-card-more',
    title: 'Space options',
    'aria-label': `Options for ${space.name}`,
    onClick: (e) => { e.stopPropagation(); spaceMenu(e, space, mode, onEnterSpace); },
  }, ico('more', 14));

  return h('div', {
    class: 'card space-card',
    role: 'button',
    tabIndex: 0,
    title: space.path,
    onClick: () => onEnterSpace(space.id),
    onKeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onEnterSpace(space.id); } },
    onContextmenu: (e) => spaceMenu(e, space, mode, onEnterSpace),
  },
  h('div', { class: 'space-card-top' },
    h('span', { class: 'space-card-ico' }, ico(mode.icon, 18)),
    h('div', { class: 'space-card-actions' },
      space.isExample && h('span', { class: 'space-example-badge', title: 'Example folder (can be removed)' }, 'Example'),
      moreBtn)),
  h('div', { class: 'space-card-body' },
    h('strong', { class: 'space-card-name' }, space.name),
    h('span', { class: 'space-card-path muted small' }, shortenHomePath(space.path))));
}

function addCard(mode) {
  return h('button', {
    class: 'space-card space-add',
    type: 'button',
    title: `Add folder to ${mode.label}`,
    onClick: () => { pickNewSpace(mode).catch((err) => toast(err.message, { kind: 'error' })); },
  },
  h('span', { class: 'space-add-ico' }, ico('plus', 20)),
  h('span', { class: 'space-add-label' }, 'Add'));
}

export function renderSpacesHub(container, { onEnterSpace }) {
  const page = h('div', { class: 'hub-page' });
  const wrap = h('div', { class: 'hub-wrap' }, h('div', { class: 'side-drag full' }), page);
  clear(container).append(wrap);

  const paint = () => {
    clear(page);
    const studyMode = MODE_LIST[0];
    const studyList = spaces(studyMode.id).slice().sort((a, b) => (b.lastOpenedAt || 0) - (a.lastOpenedAt || 0) || a.name.localeCompare(b.name));

    page.append(
      h('header', { class: 'hub-header' },
        h('div', { class: 'hub-brand' },
          h('h1', null, 'Lumen'),
          h('p', { class: 'muted' }, studyList.length
            ? 'Choose a study space to open or add a new folder.'
            : 'No study space configured. Choose your study folder to get started.')),
        h('button', {
          type: 'button',
          class: 'btn',
          title: 'Settings (⌘,)',
          onClick: () => openSettings(),
        }, ico('settings', 15), 'Settings')),
    );

    if (!studyList.length) {
      page.append(h('div', { class: 'empty' },
        ico('folder-open', 28),
        h('h3', null, 'Choose your study workspace folder'),
        h('p', { class: 'muted' }, 'Select the folder containing your courses, PDFs, and notes.'),
        h('button', {
          type: 'button',
          class: 'btn primary',
          onClick: async () => {
            try {
              const space = await pickNewSpace(studyMode);
              if (space) onEnterSpace(space.id);
            } catch (err) {
              toast(err.message, { kind: 'error' });
            }
          },
        }, ico('folder-open', 15), 'Choose workspace folder…')));
      return;
    }

    const rows = h('div', { class: 'hub-rows' });
    for (const mode of MODE_LIST) {
      const list = spaces(mode.id).slice().sort((a, b) => (b.lastOpenedAt || 0) - (a.lastOpenedAt || 0) || a.name.localeCompare(b.name));
      rows.append(h('section', { class: 'mode-row', 'data-mode': mode.id },
        h('div', { class: 'mode-row-head' },
          h('div', { class: 'mode-row-title' },
            ico(mode.icon, 17),
            h('h2', null, mode.label),
            list.length > 0 && h('span', { class: 'badge' }, list.length)),
          h('p', { class: 'muted small' }, mode.description)),
        h('div', { class: 'space-row-grid' },
          list.map((s) => spaceCard(s, mode, onEnterSpace)),
          addCard(mode))));
    }
    page.append(rows);
  };

  paint();
  const off = on('change', (what) => { if (what === 'spaces') paint(); });
  return off;
}
