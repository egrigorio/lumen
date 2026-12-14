// Modal de Configurações (pop-up em duas colunas com busca, seções por categoria e controles ao vivo).
import { h, clear, ico, segmented, toast, debounce, fmtShortcut } from '../dom.js';
import { renderMarkdown } from '../md.js';
import {
  state, on, subject, getSubjectIds, updateSettings, updateViewSetting, updateSubject,
  isViewEnabled, SUBJECT_COLORS, activeSpace, activeMode, hasFeature, updateSpace, refreshIndex, refreshAiStatus,
} from '../state.js';
import { openAgyAuthModal } from './agy-auth-modal.js';
import {
  ACCENT_PRESETS, FONT_SIZE_PRESETS, READING_SIZE_PRESETS, normalizeSettingsSearch,
} from '../lib/preferences.js';
import { openView } from '../router.js';

const api = window.lumen;

let activeDialog = null;
let activeController = null;
let lastSection = 'appearance';

export async function chooseVault() {
  const mode = activeMode();
  const dir = await api.vault.choose({ title: mode.chooseTitle, message: mode.chooseMessage });
  if (!dir) return false;
  const sp = activeSpace();
  if (sp) updateSpace(sp.id, { path: dir });
  else updateSettings({ vaultPath: dir });
  // O processo principal reconfigura o vault ao salvar; recarregar garante um estado limpo.
  await api.data.save(state.data);
  location.reload();
  return true;
}

export function isSettingsOpen() {
  return Boolean(activeDialog && activeDialog.open);
}

export function closeSettings() {
  if (activeDialog && activeDialog.open) activeDialog.close();
}

// Switch acessível estilo macOS/Claude Desktop.
function switchControl({ checked, label, onChange }) {
  const input = h('input', {
    type: 'checkbox',
    role: 'switch',
    class: 'settings-switch-input',
    checked: Boolean(checked),
    'aria-label': label,
    onChange: (e) => onChange(e.target.checked),
  });
  return h('label', { class: 'settings-switch' },
    input,
    h('span', { class: 'settings-switch-track', 'aria-hidden': 'true' },
      h('span', { class: 'settings-switch-thumb' })));
}

// Linha padrão de configuração: título (+ badge opcional) e descrição à esquerda, controle à direita.
function settingRow({ title, desc, badge, control, stacked = false }) {
  return h('div', { class: `settings-row ${stacked ? 'stacked' : ''}` },
    h('div', { class: 'settings-row-info' },
      h('div', { class: 'settings-row-title' },
        h('strong', null, title),
        badge ? h('span', { class: 'settings-badge' }, badge) : ''),
      desc ? h('p', { class: 'settings-row-desc' }, desc) : ''),
    control ? h('div', { class: 'settings-row-control' }, control) : '');
}

function systemSchemeLabel() {
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  } catch { return 'system'; }
}

// ---------- Definição das seções ----------
function buildSections({ onClose, onReloadSubjects, updateState, onCheckUpdate, onApplyUpdate }) {
  const s = state.data.settings;
  const mode = activeMode();
  const sp = activeSpace();
  const inStudy = hasFeature('gamification');

  return [
    {
      id: 'appearance',
      group: 0,
      label: 'Appearance',
      icon: 'sun',
      items: [
        {
          title: 'Theme',
          desc: `Choose light, dark, or match your system appearance (currently ${systemSchemeLabel()}).`,
          keywords: 'theme light dark mode auto automatic appearance',
          render: () => settingRow({
            title: 'Theme',
            desc: `Match system (currently ${systemSchemeLabel()}) or force light/dark.`,
            control: segmented([
              { value: 'auto', label: 'Auto' },
              { value: 'light', label: 'Light', icon: 'sun' },
              { value: 'dark', label: 'Dark', icon: 'moon' },
            ], s.theme || 'auto', (v) => updateSettings({ theme: v })),
          }),
        },
        {
          title: 'Accent color',
          desc: 'Sets the primary color for buttons, selections, highlights, and active controls.',
          keywords: 'color accent system blue purple pink red orange green graphite',
          render: () => {
            const current = s.accentColor || 'blue';
            return settingRow({
              title: 'Accent color',
              desc: 'Highlight color used for buttons, selections, and active indicators.',
              control: h('div', { class: 'accent-swatches', role: 'radiogroup', 'aria-label': 'Accent color' },
                ACCENT_PRESETS.map((preset) => h('button', {
                  type: 'button',
                  class: `accent-swatch ${current === preset.id ? 'on' : ''}`,
                  style: { '--swatch': preset.swatch },
                  role: 'radio',
                  'aria-checked': String(current === preset.id),
                  'aria-label': preset.label,
                  title: preset.label,
                  onClick: () => updateSettings({ accentColor: preset.id }),
                }))),
            });
          },
        },
        {
          title: 'Interface font size',
          desc: 'Adjusts text size in menus, sidebar, and dialogs.',
          keywords: 'font size text interface ui small large',
          render: () => settingRow({
            title: 'Font size',
            desc: 'Adjusts text scale across the interface and sidebar.',
            control: segmented(
              FONT_SIZE_PRESETS.map((f) => ({ value: f.id, label: f.label })),
              s.fontSize || 'default',
              (v) => updateSettings({ fontSize: v }),
            ),
          }),
        },
        {
          title: 'Reading size',
          desc: 'Controls text size in Markdown notes and the editor.',
          keywords: 'reading markdown notes editor font text size',
          render: () => settingRow({
            title: 'Reading size',
            desc: 'Base text size in Markdown notes and the editor.',
            control: segmented(
              READING_SIZE_PRESETS.map((f) => ({ value: f.id, label: f.label })),
              s.readingFontSize || 'default',
              (v) => updateSettings({ readingFontSize: v }),
            ),
          }),
        },
        {
          title: 'Window zoom',
          desc: fmtShortcut('Zoom the entire window in or out (shortcuts ⌘+, ⌘−, and ⌘0).'),
          keywords: 'zoom scale window enlarge shrink actual size',
          render: () => settingRow({
            title: 'Interface zoom',
            desc: fmtShortcut('Zoom the entire window (shortcuts ⌘+, ⌘−, and ⌘0).'),
            control: h('div', { class: 'row' },
              h('button', { type: 'button', class: 'btn small', onClick: () => api.zoomUI('out') }, ico('minus', 12)),
              h('button', { type: 'button', class: 'btn small', onClick: () => api.zoomUI('reset') }, '100%'),
              h('button', { type: 'button', class: 'btn small', onClick: () => api.zoomUI('in') }, ico('plus', 12))),
          }),
        },
      ],
    },
    {
      id: 'interface',
      group: 0,
      label: 'Interface & views',
      icon: 'layers',
      items: [
        {
          title: 'Streak & XP in footer',
          desc: 'Shows the streak flame, level, and daily goal bar in the sidebar.',
          keywords: 'streak xp level progress footer sidebar gamification view',
          render: () => settingRow({
            title: 'Streak & XP',
            badge: !inStudy ? 'Study Mode' : '',
            desc: 'Shows streak days, level, and progress bar in the sidebar footer.',
            control: switchControl({
              checked: isViewEnabled('streak'),
              label: 'Show streak and XP in footer',
              onChange: (v) => updateViewSetting('streak', v),
            }),
          }),
        },
        {
          title: 'Review section in sidebar',
          desc: 'Displays Flashcards and Quizzes directly in the sidebar.',
          keywords: 'review flashcards quizzes sidebar view hide show',
          render: () => settingRow({
            title: 'Review section in sidebar',
            badge: !hasFeature('review') ? 'Study Mode' : '',
            desc: 'Shows Flashcards and Quizzes shortcuts above folders.',
            control: switchControl({
              checked: isViewEnabled('review'),
              label: 'Show Review section in sidebar',
              onChange: (v) => updateViewSetting('review', v),
            }),
          }),
        },
        {
          title: 'Focus timer (Pomodoro)',
          desc: 'Shows the focus timer chip in the top toolbar.',
          keywords: 'pomodoro focus timer clock toolbar view',
          render: () => settingRow({
            title: 'Focus timer (Pomodoro)',
            desc: 'Shows the timer button in the top bar for timed study sessions.',
            control: switchControl({
              checked: isViewEnabled('focusTimer'),
              label: 'Show focus timer',
              onChange: (v) => updateViewSetting('focusTimer', v),
            }),
          }),
        },
        {
          title: 'Study status in file tree',
          desc: 'Shows a completed indicator next to mastered materials.',
          keywords: 'status completed check tree files study view',
          render: () => settingRow({
            title: 'Study status in file tree',
            badge: !hasFeature('studyStatus') ? 'Study Mode' : '',
            desc: 'Shows the completion badge next to files in the sidebar.',
            control: switchControl({
              checked: isViewEnabled('studyStatus'),
              label: 'Show study status in file tree',
              onChange: (v) => updateViewSetting('studyStatus', v),
            }),
          }),
        },
        {
          title: 'Course emojis',
          desc: 'Shows custom course emojis in the file tree.',
          keywords: 'emoji icon courses folders sidebar',
          render: () => settingRow({
            title: 'Course emojis',
            badge: !mode.useSubjectEmoji ? 'Study Mode' : '',
            desc: 'Displays each course emoji in the sidebar instead of a folder icon.',
            control: switchControl({
              checked: isViewEnabled('subjectEmojis'),
              label: 'Show course emojis',
              onChange: (v) => updateViewSetting('subjectEmojis', v),
            }),
          }),
        },
        {
          title: 'Achievement notifications',
          desc: 'Shows alerts when you reach your daily goal, level up, or unlock achievements.',
          keywords: 'notifications toast achievement daily goal level celebration',
          render: () => settingRow({
            title: 'Achievement notifications',
            badge: !inStudy ? 'Study Mode' : '',
            desc: 'Shows alerts when hitting your daily goal, leveling up, or unlocking achievements.',
            control: switchControl({
              checked: isViewEnabled('celebrations'),
              label: 'Show achievement notifications',
              onChange: (v) => updateViewSetting('celebrations', v),
            }),
          }),
        },
      ],
    },
    {
      id: 'study',
      group: 1,
      label: 'Study & focus',
      icon: 'target',
      items: [
        {
          title: 'Daily XP goal',
          desc: 'A card review earns up to 10 XP, a correct quiz answer 12 XP, and each study minute 1 XP.',
          keywords: 'daily goal xp target points study',
          render: () => settingRow({
            title: 'Daily goal',
            badge: !inStudy ? 'Study Mode' : '',
            desc: 'Review earns up to 10 XP, quiz answer 12 XP, and each study minute 1 XP.',
            control: segmented(
              [30, 60, 100, 150].map((n) => ({ value: n, label: `${n} XP` })),
              s.dailyGoalXp || 60,
              (v) => updateSettings({ dailyGoalXp: v }),
            ),
          }),
        },
        {
          title: 'Default focus duration',
          desc: 'Initial Pomodoro timer length when opening the app.',
          keywords: 'pomodoro focus duration minutes time 25 50 15',
          render: () => settingRow({
            title: 'Default focus duration',
            desc: 'Default length for focus timer sessions in the top bar.',
            control: segmented(
              [15, 25, 50].map((m) => ({ value: m, label: `${m} min` })),
              s.focusMinutes || 25,
              (v) => updateSettings({ focusMinutes: v }),
            ),
          }),
        },
        {
          title: 'Automatic study time tracker',
          desc: 'Automatically tracks study minutes while a material is open and focused.',
          keywords: 'study time tracker automatic minutes stats',
          render: () => settingRow({
            title: 'Automatic study time tracker',
            badge: !hasFeature('studyTimer') ? 'Study Mode' : '',
            desc: 'Automatically counts study minutes while the window is focused and active.',
            control: switchControl({
              checked: isViewEnabled('studyTimer'),
              label: 'Enable automatic study time tracker',
              onChange: (v) => updateViewSetting('studyTimer', v),
            }),
          }),
        },
      ],
    },
    {
      id: 'subjects',
      group: 1,
      label: mode.folderLabel,
      icon: 'folder',
      items: [
        {
          title: `Manage ${mode.folderLabel.toLowerCase()}`,
          desc: 'Customize name, emoji, color, or create a new folder in the active space.',
          keywords: 'courses subjects projects folders colors emoji rename manage create',
          render: () => {
            const box = h('div', { class: 'settings-subjects' });
            if (s.vaultPath) {
              const nameInput = h('input', {
                class: 'input',
                placeholder: `New ${mode.itemLabel.toLowerCase()}…`,
                'aria-label': `New ${mode.itemLabel.toLowerCase()} name`,
              });
              const createBtn = h('button', { type: 'button', class: 'btn primary', onClick: () => submitNew() }, ico('plus', 13), 'Create');
              const submitNew = async () => {
                const name = nameInput.value.trim();
                if (!name) return;
                createBtn.disabled = true;
                try {
                  await api.vault.createFolder('', name);
                  nameInput.value = '';
                  await onReloadSubjects();
                  toast(`${mode.itemLabel} "${name}" created.`, { kind: 'success' });
                } catch (err) {
                  toast(err.message, { kind: 'error' });
                } finally {
                  createBtn.disabled = false;
                }
              };
              nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submitNew(); } });
              box.append(h('div', { class: 'settings-subject-add' }, nameInput, createBtn));
            }

            const ids = getSubjectIds();
            if (!ids.length) {
              box.append(h('p', { class: 'muted small settings-empty-note' },
                s.vaultPath
                  ? `Subfolders will appear here once your ${mode.rootLabel} contains folders.`
                  : 'Open a space to customize its folders and colors.'));
              return box;
            }

            const list = h('div', { class: 'subject-list' });
            for (const id of ids) {
              const sub = subject(id);
              const save = debounce((patch) => updateSubject(id, patch), 280);
              list.append(h('div', { class: 'subject-edit' },
                mode.useSubjectEmoji ? h('input', {
                  class: 'input emoji',
                  value: sub.emoji,
                  maxLength: 4,
                  'aria-label': `Emoji for ${id}`,
                  onInput: (e) => save({ emoji: e.target.value.trim() }),
                }) : '',
                h('div', { class: 'grow' },
                  h('input', {
                    class: 'input',
                    value: sub.name,
                    'aria-label': `Name for ${id}`,
                    onInput: (e) => save({ name: e.target.value.trim() }),
                  }),
                  h('span', { class: 'muted small' }, `Folder: ${id}`)),
                h('div', { class: 'swatches', role: 'radiogroup', 'aria-label': `Color for ${id}` },
                  SUBJECT_COLORS.map((c, i) => h('button', {
                    type: 'button',
                    class: `swatch ${sub.color === c ? 'on' : ''}`,
                    style: { background: c },
                    role: 'radio',
                    'aria-checked': String(sub.color === c),
                    'aria-label': `Color ${i + 1}`,
                    onClick: () => updateSubject(id, { color: c }),
                  })))));
            }
            box.append(list);
            return box;
          },
        },
      ],
    },
    {
      id: 'vault',
      group: 1,
      label: 'Space & files',
      icon: 'grid',
      items: [
        {
          title: sp ? `Space · ${sp.name}` : `${mode.singular} folder`,
          desc: s.vaultPath || 'No folder selected',
          keywords: 'space folder vault directory switch change files',
          render: () => settingRow({
            title: sp ? `${sp.name} (${mode.label})` : `${mode.singular} folder`,
            desc: s.vaultPath
              ? `${s.vaultPath} — Lumen never modifies your original files without asking.`
              : 'No space selected right now.',
            control: h('div', { class: 'row' },
              h('button', {
                type: 'button',
                class: 'btn',
                onClick: () => { onClose(); window.dispatchEvent(new CustomEvent('lumen:open-hub')); },
              }, 'Switch space…'),
              sp ? h('button', { type: 'button', class: 'btn', onClick: chooseVault }, 'Change folder…') : ''),
          }),
        },
        {
          title: 'Hidden folders & files',
          desc: 'Comma-separated names excluded from the file tree and search.',
          keywords: 'hidden ignore ignoreNames folders files filter',
          render: () => settingRow({
            title: 'Hidden folders & files',
            desc: 'Exact comma-separated names ignored by Lumen.',
            stacked: true,
            control: h('textarea', {
              class: 'textarea',
              rows: 2,
              value: (s.ignoreNames || []).join(', '),
              onChange: (e) => {
                updateSettings({ ignoreNames: e.target.value.split(',').map((x) => x.trim()).filter(Boolean) });
                toast('List updated. Reopen the app to reload the tree.', { kind: 'success' });
              },
            }),
          }),
        },
        {
          title: 'Hidden paths',
          desc: `Paths relative to the ${mode.rootLabel}, separated by commas.`,
          keywords: 'paths hidden ignorePaths ignore relative',
          render: () => settingRow({
            title: 'Hidden paths',
            desc: `Relative to the ${mode.rootLabel}, separated by commas.`,
            stacked: true,
            control: h('input', {
              class: 'input',
              value: (s.ignorePaths || []).join(', '),
              onChange: (e) => {
                updateSettings({ ignorePaths: e.target.value.split(',').map((x) => x.trim()).filter(Boolean) });
                toast('List updated. Reopen the app to reload the tree.', { kind: 'success' });
              },
            }),
          }),
        },
      ],
    },
    {
      id: 'ai',
      group: 2,
      label: 'AI & Agent',
      icon: 'sparkles',
      items: [
        {
          title: 'Local AI provider',
          desc: 'Choose which agent to use in the assistant and for generating summaries, flashcards, and quizzes.',
          keywords: 'ai agy antigravity claude opencode provider cli status assistant free',
          render: () => settingRow({
            title: 'AI provider',
            desc: 'Auto picks the best available agent (Antigravity, Claude, or OpenCode). Switching restarts the assistant session.',
            control: segmented(
              [
                { value: 'auto', label: 'Auto' },
                { value: 'claude', label: 'Claude' },
                { value: 'agy', label: 'Antigravity' },
                { value: 'opencode', label: 'OpenCode' },
              ],
              s.aiProvider || 'auto',
              (v) => updateSettings({ aiProvider: v }),
            ),
          }),
        },
        {
          title: 'Antigravity CLI (agy)',
          desc: 'Status and authentication for the Antigravity CLI (Google account or API key).',
          keywords: 'ai agy antigravity cli status connect login google api key',
          render: () => {
            const agy = state.ai.agy || {};
            const installed = Boolean(agy.installed ?? state.ai.providers?.agy ?? (state.ai.available && state.ai.provider === 'agy'));
            const authenticated = Boolean(agy.authenticated);
            const methodLabel = agy.authMethod === 'api-key'
              ? 'Connected via API key'
              : agy.authMethod === 'oauth'
                ? 'Connected via Google'
                : null;

            if (!installed && !authenticated) {
              return settingRow({
                title: 'Antigravity CLI (agy) not found',
                desc: 'Install the CLI or connect with your Gemini API key.',
                control: h('div', { class: 'row' },
                  h('span', { class: 'pill warn' }, 'Unavailable'),
                  h('button', {
                    type: 'button',
                    class: 'btn small',
                    onClick: () => openAgyAuthModal({ focusKey: true }),
                  }, 'Enter API key…')),
              });
            }

            if (!authenticated) {
              return settingRow({
                title: 'Antigravity ready to connect',
                desc: 'Sign in with your Google account or enter an API key to enable the assistant.',
                control: h('div', { class: 'row' },
                  h('span', { class: 'pill warn' }, 'Not connected'),
                  h('button', {
                    type: 'button',
                    class: 'btn primary small',
                    onClick: () => openAgyAuthModal(),
                  }, 'Connect…')),
              });
            }

            return settingRow({
              title: 'Antigravity connected',
              desc: `${methodLabel ? `${methodLabel} · ` : ''}Active for the assistant and generating summaries, flashcards, and quizzes.`,
              control: h('div', { class: 'row' },
                h('span', { class: 'pill ok' }, 'Connected'),
                h('button', {
                  type: 'button',
                  class: 'btn small',
                  onClick: () => openAgyAuthModal(),
                }, 'Switch account'),
                h('button', {
                  type: 'button',
                  class: 'btn ghost small danger-text',
                  onClick: async () => {
                    try {
                      await api.agent.logout();
                      await refreshAiStatus();
                      toast('Antigravity disconnected.');
                    } catch (err) {
                      toast(err.message, { kind: 'error' });
                    }
                  },
                }, 'Disconnect')),
            });
          },
        },
        {
          title: 'Claude Code (claude)',
          desc: 'Status of the Claude Code CLI installed on your machine to use your Claude account directly in Lumen.',
          keywords: 'ai claude code cli anthropic status connect login',
          render: () => {
            const ok = Boolean(state.ai.providers?.claude);
            return settingRow({
              title: ok ? 'Claude Code (claude) detected' : 'Claude Code (claude) not found',
              desc: ok
                ? 'Available to chat about your folders and generate summaries, flashcards, and quizzes with your Claude account.'
                : 'Install Claude Code (claude) and sign in from your terminal to use your Claude account inside Lumen.',
              control: h('span', { class: `pill ${ok ? 'ok' : 'warn'}` }, ok ? 'Available' : 'Unavailable'),
            });
          },
        },
        {
          title: 'OpenCode CLI (opencode)',
          desc: 'Status of the free default agent (OpenCode) installed on your machine.',
          keywords: 'ai opencode cli status free models acp default agent install',
          render: () => {
            const ok = Boolean(state.ai.providers?.opencode);
            if (ok) {
              return settingRow({
                title: 'OpenCode CLI (opencode) detected',
                desc: 'Available via ACP and CLI to run the models configured in your OpenCode.',
                control: h('span', { class: 'pill ok' }, 'Available'),
              });
            }
            const installBtn = h('button', {
              type: 'button',
              class: 'btn primary small',
              onClick: async () => {
                installBtn.disabled = true;
                installBtn.textContent = 'Installing default agent…';
                try {
                  await api.ai.installOpenCode();
                  await refreshAiStatus();
                  updateSettings({ aiProvider: 'opencode' });
                  toast('Default agent (OpenCode) installed and ready!', { kind: 'success' });
                } catch (err) {
                  toast(err.message || 'Could not install OpenCode.', { kind: 'error' });
                  installBtn.disabled = false;
                  installBtn.textContent = 'Install default agent';
                }
              },
            }, 'Install default agent');
            return settingRow({
              title: 'OpenCode CLI (opencode) not found',
              desc: 'Install the free default agent automatically to use the assistant in Lumen.',
              control: h('div', { class: 'row' },
                h('span', { class: 'pill warn' }, 'Unavailable'),
                installBtn),
            });
          },
        },
        {
          title: 'Default model',
          desc: 'Model used by the active provider (Claude, Antigravity, or OpenCode).',
          keywords: 'model gemini flash claude sonnet haiku opencode ai aiModel opencodeModel',
          render: () => {
            const usingOpenCode = s.aiProvider === 'opencode' || (s.aiProvider !== 'agy' && s.aiProvider !== 'claude' && state.ai.provider === 'opencode');
            if (usingOpenCode) {
              const sel = h('select', {
                class: 'select',
                'aria-label': 'OpenCode default model',
                onChange: () => updateSettings({ opencodeModel: sel.value }),
              }, h('option', { value: '', selected: !s.opencodeModel }, 'OpenCode default'));
              if (s.opencodeModel) sel.append(h('option', { value: s.opencodeModel, selected: true }, s.opencodeModel));
              api.ai.models?.().then((models) => {
                if (!sel.isConnected || !Array.isArray(models) || !models.length) return;
                const cur = state.data.settings.opencodeModel || '';
                clear(sel).append(
                  h('option', { value: '', selected: !cur }, 'OpenCode default'),
                  ...models.map((m) => h('option', { value: m, selected: m === cur }, m)),
                );
              }).catch(() => {});
              return settingRow({
                title: 'Default model (OpenCode)',
                desc: 'List fetched from `opencode models`. Leave on default to use the model configured in OpenCode.',
                control: sel,
              });
            }
            const usingClaude = s.aiProvider === 'claude' || (s.aiProvider !== 'agy' && s.aiProvider !== 'opencode' && state.ai.provider === 'claude');
            if (usingClaude) {
              return settingRow({
                title: 'Default model (Claude)',
                desc: 'Claude Haiku is faster; Claude Sonnet writes richer answers and questions.',
                control: segmented(
                  [{ value: 'fast', label: 'Claude Haiku' }, { value: 'quality', label: 'Claude Sonnet' }],
                  s.aiModel === 'fast' ? 'fast' : 'quality',
                  (v) => updateSettings({ aiModel: v }),
                ),
              });
            }
            return settingRow({
              title: 'Default model (Antigravity)',
              desc: 'Gemini Flash is faster; Claude Sonnet writes richer questions.',
              control: segmented(
                [{ value: 'fast', label: 'Gemini Flash' }, { value: 'quality', label: 'Claude Sonnet' }],
                s.aiModel === 'sonnet' || s.aiModel === 'quality' ? 'quality' : 'fast',
                (v) => updateSettings({ aiModel: v }),
              ),
            });
          },
        },
        {
          title: 'Confirm before sending content',
          desc: 'Asks for confirmation before sending a file to the model provider.',
          keywords: 'warning privacy consent send content ai',
          render: () => settingRow({
            title: 'Confirm before sending content',
            desc: 'Shows a confirmation prompt before sending file text to the AI model.',
            control: switchControl({
              checked: !s.aiConsent,
              label: 'Show confirmation before sending content to AI',
              onChange: (showWarning) => updateSettings({ aiConsent: !showWarning }),
            }),
          }),
        },
        {
          title: 'Connected portals (Web)',
          desc: 'Saved sessions for educational sites (like Cisco NetAcad) used by the assistant to fetch materials.',
          keywords: 'portal web netacad login session cookies download materials scrape',
          render: () => {
            const box = h('div', { class: 'web-portals-box' }, h('span', { class: 'muted small' }, 'Loading…'));
            const domainOf = (origin) => {
              try { return new URL(String(origin || '')).hostname.toLowerCase().replace(/^www\./, ''); } catch { return String(origin || '').toLowerCase().replace(/^www\./, ''); }
            };
            const load = () => {
              Promise.all([
                api.web?.status?.().catch(() => []),
                api.web?.hints?.().catch(() => []),
              ]).then(([list, hints]) => {
                if (!box.isConnected) return;
                clear(box);
                const portals = Array.isArray(list) ? list : [];
                const hintList = Array.isArray(hints) ? hints : [];
                const hintByDomain = new Map(hintList.map((hi) => [hi.domain, hi]));
                const renderedHintDomains = new Set();

                if (!portals.length && !hintList.length) {
                  box.append(h('span', { class: 'muted small' }, 'No connected portals'));
                  return;
                }

                for (const item of portals) {
                  const dom = domainOf(item.origin);
                  const hintRec = hintByDomain.get(dom);
                  if (hintRec) renderedHintDomains.add(dom);
                  box.append(h('div', { class: 'web-portal-item' },
                    h('div', { class: 'row', style: { gap: '6px', alignItems: 'center' } },
                      h('button', {
                        type: 'button',
                        class: 'btn small',
                        title: `Disconnect ${item.origin}`,
                        onClick: async () => {
                          await api.web.disconnect(item.origin);
                          toast(`${item.label} session ended.`);
                          load();
                        },
                      }, `${item.label} ×`)),
                    hintRec && h('div', { class: 'site-hint-preview' },
                      h('span', { class: 'site-hint-text', title: hintRec.hint }, hintRec.hint),
                      h('button', {
                        type: 'button',
                        class: 'btn tiny',
                        onClick: async () => {
                          await api.web.clearHint(hintRec.domain);
                          toast(`Navigation hint for ${hintRec.domain} removed.`);
                          load();
                        },
                      }, 'Clear hint'))));
                }

                for (const hintRec of hintList) {
                  if (renderedHintDomains.has(hintRec.domain)) continue;
                  box.append(h('div', { class: 'web-portal-item' },
                    h('span', { class: 'muted small' }, hintRec.domain),
                    h('div', { class: 'site-hint-preview' },
                      h('span', { class: 'site-hint-text', title: hintRec.hint }, hintRec.hint),
                      h('button', {
                        type: 'button',
                        class: 'btn tiny',
                        onClick: async () => {
                          await api.web.clearHint(hintRec.domain);
                          toast(`Navigation hint for ${hintRec.domain} removed.`);
                          load();
                        },
                      }, 'Clear hint'))));
                }
              }).catch(() => {
                if (box.isConnected) clear(box).append(h('span', { class: 'muted small' }, 'Unavailable'));
              });
            };
            load();
            return settingRow({
              title: 'Connected web portals',
              desc: 'When the assistant fetches materials from an authenticated site, the session (SSO/2FA) and any navigation hints are stored securely here.',
              control: box,
            });
          },
        },
        {
          title: 'Other agents (MCP)',
          desc: 'Connect Claude Code, Cursor, or another agent to your study folder.',
          keywords: 'mcp agent claude code cursor external server',
          render: () => settingRow({
            title: 'Other agents (MCP)',
            desc: 'Connect Claude Code, Cursor, or another agent to your folder to create flashcards and quizzes.',
            control: h('button', {
              type: 'button',
              class: 'btn',
              onClick: () => { onClose(); openView('agent'); },
            }, 'Configure'),
          }),
        },
      ],
    },
    {
      id: 'app',
      group: 3,
      label: 'App',
      icon: 'info',
      items: [
        {
          title: 'Automatic updates',
          desc: 'Checks GitHub for new Lumen releases.',
          keywords: 'update version github restart auto',
          render: () => {
            const st = updateState.status?.state || 'idle';
            const info = {
              disabled: ['Automatic updates disabled', 'Only works in installed builds of Lumen (built with npm run dist).'],
              checking: ['Checking for updates…', 'Querying GitHub.'],
              preparing: ['Preparing new version…', 'Runs in the background; you can keep using the app.'],
              ready: ['New version ready', updateState.status?.message || 'Restart Lumen to use the new version.'],
              error: ['Could not update', updateState.status?.error || 'Unknown error.'],
              idle: [updateState.status?.upToDate ? 'Lumen is up to date' : 'Automatic updates enabled', 'Lumen checks for new versions on launch and every 30 minutes.'],
            }[st] || ['', ''];
            const pill = { ready: ['ok', 'Available'], error: ['warn', 'Error'], disabled: ['warn', 'Disabled'], preparing: ['', 'Preparing'], checking: ['', 'Checking'] }[st]
              || (updateState.status?.upToDate ? ['ok', 'Up to date'] : null);
            return settingRow({
              title: info[0],
              desc: info[1],
              control: pill ? h('span', { class: `pill ${pill[0]}` }, pill[1]) : '',
            });
          },
        },
        {
          title: 'Installed version',
          desc: 'Current commit and action to check for or apply updates.',
          keywords: 'version commit build check updates',
          render: () => {
            const st = updateState.status?.state || 'idle';
            const short = updateState.status?.current ? updateState.status.current.slice(0, 7) : null;
            const built = updateState.status?.builtAt ? new Date(updateState.status.builtAt).toLocaleString('en-US', { dateStyle: 'short', timeStyle: 'short' }) : null;
            const busy = st === 'checking' || st === 'preparing';
            const action = st === 'ready'
              ? h('button', { type: 'button', class: 'btn primary', disabled: updateState.applying, onClick: onApplyUpdate },
                ico('refresh', 13), updateState.applying ? 'Restarting…' : 'Restart and update')
              : h('button', { type: 'button', class: 'btn', disabled: busy || st === 'disabled', onClick: onCheckUpdate },
                busy ? h('span', { class: 'spinner small' }) : ico('refresh', 13), 'Check for updates');
            return settingRow({
              title: 'Installed version',
              desc: short ? `Commit ${short}${built ? ` · built ${built}` : ''}` : 'Development mode',
              control: action,
            });
          },
        },
        {
          title: 'Data location',
          desc: 'Study data, settings, and history are stored locally on your computer.',
          keywords: 'data json storage local file backup userData',
          render: () => settingRow({
            title: 'Local storage',
            desc: '~/Library/Application Support/Lumen/lumen-data.json',
          }),
        },
        {
          title: 'Welcome guide',
          desc: 'Review the initial Lumen introduction.',
          keywords: 'onboarding welcome introduction tutorial guide',
          render: () => settingRow({
            title: 'Welcome guide',
            desc: 'Review the quick tour shown on first launch.',
            control: h('button', {
              type: 'button',
              class: 'btn',
              onClick: () => {
                onClose();
                window.dispatchEvent(new CustomEvent('lumen:open-onboarding'));
              },
            }, ico('sparkles', 13), 'Open welcome guide'),
          }),
        },
      ],
    },
    {
      id: 'help',
      group: 3,
      label: 'Help',
      icon: 'quiz',
      items: [
        {
          title: 'Lumen help assistant',
          desc: 'Dedicated chat to answer questions about features, shortcuts, and using the app.',
          keywords: 'help questions assistant chat shortcuts how to use',
          render: () => renderHelpChat(),
        },
      ],
    },
  ];
}

const helpMessages = [
  {
    role: 'assistant',
    text: 'Hi! I am the **Lumen** help assistant. I only answer questions about features, shortcuts, and using the app. How can I help?',
  },
];

function renderHelpChat() {
  let busy = false;
  const list = h('div', { class: 'help-chat-list' });
  const input = h('textarea', {
    class: 'textarea help-chat-input',
    rows: 2,
    placeholder: 'Ask something about Lumen (e.g. how to pin tabs, delete example folders…)',
  });
  const sendBtn = h('button', { type: 'button', class: 'btn primary small' }, 'Ask');

  const suggestions = [
    'How do I pin a tab?',
    'Can I delete the example folders?',
    'How do flashcards work?',
    'How do I connect my agent?',
  ];

  const paintMessages = () => {
    clear(list);
    for (const m of helpMessages) {
      const bubble = h('div', { class: `help-chat-msg ${m.role}` });
      if (m.role === 'assistant') {
        bubble.append(h('div', { class: 'help-chat-md', html: renderMarkdown(m.text) }));
      } else {
        bubble.textContent = m.text;
      }
      list.append(bubble);
    }
    if (busy) {
      list.append(h('div', { class: 'help-chat-msg assistant' }, h('span', { class: 'muted small' }, 'Thinking…')));
    }
    requestAnimationFrame(() => { list.scrollTop = list.scrollHeight; });
  };

  const ask = async (text) => {
    const q = String(text ?? input.value).trim();
    if (!q || busy) return;
    input.value = '';
    helpMessages.push({ role: 'user', text: q });
    busy = true;
    sendBtn.disabled = true;
    paintMessages();
    try {
      const res = await api.app.helpAsk({ question: q, history: helpMessages.slice(0, -1) });
      helpMessages.push({ role: 'assistant', text: res?.answer || 'I could not answer right now.' });
    } catch (err) {
      helpMessages.push({ role: 'assistant', text: `Could not reach help: ${err.message}` });
    } finally {
      busy = false;
      sendBtn.disabled = false;
      paintMessages();
    }
  };

  sendBtn.addEventListener('click', () => ask());
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      ask();
    }
  });

  paintMessages();

  return h('div', { class: 'help-chat' },
    h('div', { class: 'help-chat-notice' },
      ico('info', 14),
      h('span', null, 'This chat only answers questions about Lumen and does not perform other tasks.')),
    list,
    h('div', { class: 'help-chat-chips' },
      suggestions.map((s) => h('button', {
        type: 'button',
        class: 'help-chat-chip',
        onClick: () => ask(s),
      }, s))),
    h('div', { class: 'help-chat-compose' }, input, sendBtn));
}

// Fallback de light-dismiss caso o motor não suporte <dialog closedby="any">.
function attachLightDismissFallback(dialog) {
  if ('closedBy' in HTMLDialogElement.prototype) return;
  const outside = (e) => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  let pressedOutside = false;
  dialog.addEventListener('pointerdown', (e) => { pressedOutside = outside(e); });
  dialog.addEventListener('pointerup', (e) => { if (pressedOutside && outside(e)) dialog.close(); });
}

export function openSettings({ section } = {}) {
  if (activeDialog && activeDialog.open) {
    if (section && activeController) activeController.selectSection(section);
    return;
  }

  let currentSection = section || lastSection || 'appearance';
  let searchQuery = '';
  const updateState = { status: null, applying: false };

  const dialog = h('dialog', {
    class: 'settings-dialog',
    closedby: 'any',
    'aria-labelledby': 'settings-modal-title',
  });
  attachLightDismissFallback(dialog);

  const searchInput = h('input', {
    type: 'search',
    class: 'settings-search-input',
    placeholder: 'Search',
    'aria-label': 'Search settings',
    onInput: (e) => { searchQuery = e.target.value; paintContent(); },
  });
  const navList = h('nav', { class: 'settings-nav', 'aria-label': 'Settings sections' });
  const contentArea = h('div', { class: 'settings-content' });

  const header = h('header', { class: 'settings-header' },
    h('h1', { id: 'settings-modal-title' }, 'Settings'),
    h('button', {
      type: 'button',
      class: 'icon-btn settings-close',
      title: 'Close (Esc)',
      'aria-label': 'Close settings',
      onClick: () => dialog.close(),
    }, ico('x', 16)));

  const body = h('div', { class: 'settings-body' },
    h('aside', { class: 'settings-sidebar' },
      h('div', { class: 'settings-search' }, ico('search', 14), searchInput),
      navList),
    contentArea);

  dialog.append(header, body);

  const onCheckUpdate = () => {
    updateState.status = { ...updateState.status, state: 'checking' };
    paintContent();
    api.update.check().catch((err) => toast(err.message, { kind: 'error' }));
  };

  const onApplyUpdate = async () => {
    updateState.applying = true;
    paintContent();
    try {
      await api.update.apply();
    } catch (err) {
      updateState.applying = false;
      toast(err.message, { kind: 'error', timeout: 8000 });
      paintContent();
    }
  };

  const onReloadSubjects = async () => {
    await refreshIndex();
    window.dispatchEvent(new CustomEvent('lumen:reload-tree'));
  };

  const getSections = () => buildSections({
    onClose: () => dialog.close(),
    onReloadSubjects,
    updateState,
    onCheckUpdate,
    onApplyUpdate,
  });

  const paintNav = (sections) => {
    clear(navList);
    let prevGroup = null;
    for (const sec of sections) {
      if (prevGroup !== null && sec.group !== prevGroup) {
        navList.append(h('div', { class: 'settings-nav-sep', role: 'separator' }));
      }
      prevGroup = sec.group;
      const isActive = !searchQuery.trim() && sec.id === currentSection;
      navList.append(h('button', {
        type: 'button',
        class: `settings-nav-item ${isActive ? 'active' : ''}`,
        'aria-current': isActive ? 'page' : null,
        onClick: () => {
          currentSection = sec.id;
          lastSection = sec.id;
          if (searchQuery) { searchQuery = ''; searchInput.value = ''; }
          paintAll();
          contentArea.scrollTop = 0;
        },
      }, ico(sec.icon, 15), h('span', null, sec.label)));
    }
  };

  const paintContent = () => {
    const sections = getSections();
    const scroll = contentArea.scrollTop;
    clear(contentArea);

    const q = normalizeSettingsSearch(searchQuery);
    if (q) {
      const tokens = q.split(/\s+/).filter(Boolean);
      let matches = 0;
      for (const sec of sections) {
        const hitItems = sec.items.filter((item) => {
          const hay = normalizeSettingsSearch(`${sec.label} ${item.title} ${item.desc} ${item.keywords || ''}`);
          return tokens.every((t) => hay.includes(t));
        });
        if (!hitItems.length) continue;
        matches += hitItems.length;
        contentArea.append(
          h('div', { class: 'settings-section' },
            h('h2', { class: 'settings-section-title' }, sec.label),
            h('div', { class: 'settings-rows' }, hitItems.map((it) => it.render()))),
        );
      }
      if (!matches) {
        contentArea.append(h('div', { class: 'settings-empty' },
          ico('search', 28),
          h('p', { class: 'muted' }, `No settings found for "${searchQuery.trim()}".`)));
      }
      paintNav(sections);
      return;
    }

    const sec = sections.find((x) => x.id === currentSection) || sections[0];
    currentSection = sec.id;
    lastSection = sec.id;
    contentArea.append(
      h('div', { class: 'settings-section' },
        h('h2', { class: 'settings-section-title' }, sec.label),
        h('div', { class: 'settings-rows' }, sec.items.map((it) => it.render()))),
    );
    contentArea.scrollTop = scroll;
  };

  const paintAll = () => {
    const sections = getSections();
    paintNav(sections);
    paintContent();
  };

  const onUpdate = (e) => {
    updateState.status = { ...updateState.status, ...e.detail };
    if (currentSection === 'app' || searchQuery.trim()) paintContent();
  };

  const offChange = on('change', (what) => {
    if (what === 'settings' || what === 'spaces') {
      // Evita perder o foco enquanto digita em um campo de texto dentro do conteúdo (ex.: nome da cadeira).
      const focused = document.activeElement;
      const typingInContent = focused && contentArea.contains(focused) && ((focused.tagName === 'INPUT' && focused.type !== 'checkbox') || focused.tagName === 'TEXTAREA');
      if (!typingInContent) paintAll();
    }
  });
  const offIndex = on('index', () => {
    if (currentSection === 'subjects' || searchQuery.trim()) paintContent();
  });

  window.addEventListener('lumen:update', onUpdate);
  api.update.status().then((st) => {
    updateState.status = st;
    if (activeDialog === dialog && (currentSection === 'app' || searchQuery.trim())) paintContent();
  }).catch(() => {});

  dialog.addEventListener('close', () => {
    offChange();
    offIndex();
    window.removeEventListener('lumen:update', onUpdate);
    dialog.remove();
    if (activeDialog === dialog) { activeDialog = null; activeController = null; }
  });

  document.body.append(dialog);
  activeDialog = dialog;
  activeController = {
    selectSection: (secId) => {
      currentSection = secId;
      lastSection = secId;
      searchQuery = '';
      searchInput.value = '';
      paintAll();
      contentArea.scrollTop = 0;
    },
  };

  paintAll();
  dialog.showModal();
  searchInput.focus();
}
