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
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'escuro' : 'claro';
  } catch { return 'sistema'; }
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
      label: 'Aparência',
      icon: 'sun',
      items: [
        {
          title: 'Tema',
          desc: `Escolha entre claro, escuro ou acompanhar a aparência do macOS (atualmente ${systemSchemeLabel()}).`,
          keywords: 'tema claro escuro dark mode light automatico aparencia',
          render: () => settingRow({
            title: 'Tema',
            desc: `Acompanhar o sistema (atual: ${systemSchemeLabel()}) ou fixar claro/escuro.`,
            control: segmented([
              { value: 'auto', label: 'Automático' },
              { value: 'light', label: 'Claro', icon: 'sun' },
              { value: 'dark', label: 'Escuro', icon: 'moon' },
            ], s.theme || 'auto', (v) => updateSettings({ theme: v })),
          }),
        },
        {
          title: 'Cor de destaque',
          desc: 'Define a cor principal de botões, seleções, marcadores e controles ativos.',
          keywords: 'cor destaque accent sistema azul roxo rosa vermelho laranja verde grafite',
          render: () => {
            const current = s.accentColor || 'blue';
            return settingRow({
              title: 'Cor do sistema',
              desc: 'Cor de destaque usada em botões, seleções e indicadores ativos.',
              control: h('div', { class: 'accent-swatches', role: 'radiogroup', 'aria-label': 'Cor do sistema' },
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
          title: 'Tamanho da fonte da interface',
          desc: 'Ajusta o tamanho do texto nos menus, barra lateral e diálogos.',
          keywords: 'tamanho fonte texto letra interface pequena grande',
          render: () => settingRow({
            title: 'Tamanho da fonte',
            desc: 'Ajusta a escala de texto da interface e da barra lateral.',
            control: segmented(
              FONT_SIZE_PRESETS.map((f) => ({ value: f.id, label: f.label })),
              s.fontSize || 'default',
              (v) => updateSettings({ fontSize: v }),
            ),
          }),
        },
        {
          title: 'Tamanho da leitura',
          desc: 'Controla o tamanho do texto em notas Markdown e no editor.',
          keywords: 'leitura markdown notas editor fonte texto tamanho',
          render: () => settingRow({
            title: 'Tamanho da leitura',
            desc: 'Tamanho base do texto nas notas Markdown e no editor.',
            control: segmented(
              READING_SIZE_PRESETS.map((f) => ({ value: f.id, label: f.label })),
              s.readingFontSize || 'default',
              (v) => updateSettings({ readingFontSize: v }),
            ),
          }),
        },
        {
          title: 'Zoom da janela',
          desc: fmtShortcut('Aproxima ou afasta toda a janela (atalhos ⌘+, ⌘− e ⌘0).'),
          keywords: 'zoom escala janela aumentar diminuir tamanho real',
          render: () => settingRow({
            title: 'Zoom da interface',
            desc: fmtShortcut('Aplica zoom em toda a janela (atalhos ⌘+, ⌘− e ⌘0).'),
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
      label: 'Interface e vistas',
      icon: 'layers',
      items: [
        {
          title: 'Sequência (streak) e XP no rodapé',
          desc: 'Mostra a chama de dias seguidos, o nível e a barra de meta diária na barra lateral.',
          keywords: 'streak sequencia xp nivel progresso rodape barra lateral gamificacao vista',
          render: () => settingRow({
            title: 'Sequência (streak) e XP',
            badge: !inStudy ? 'Modo Estudo' : '',
            desc: 'Mostra os dias seguidos, nível e barra de progresso no rodapé da barra lateral.',
            control: switchControl({
              checked: isViewEnabled('streak'),
              label: 'Mostrar sequência e XP no rodapé',
              onChange: (v) => updateViewSetting('streak', v),
            }),
          }),
        },
        {
          title: 'Seção Revisão na barra lateral',
          desc: 'Exibe os conjuntos de Flashcards e Quizzes diretamente na barra lateral.',
          keywords: 'revisao flashcards quizzes barra lateral vista ocultar mostrar',
          render: () => settingRow({
            title: 'Seção Revisão na barra lateral',
            badge: !hasFeature('review') ? 'Modo Estudo' : '',
            desc: 'Mostra os atalhos de Flashcards e Quizzes acima das pastas.',
            control: switchControl({
              checked: isViewEnabled('review'),
              label: 'Mostrar seção Revisão na barra lateral',
              onChange: (v) => updateViewSetting('review', v),
            }),
          }),
        },
        {
          title: 'Temporizador de foco (Pomodoro)',
          desc: 'Exibe o chip do temporizador de foco na barra de ferramentas superior.',
          keywords: 'pomodoro foco temporizador timer relogio barra ferramentas vista',
          render: () => settingRow({
            title: 'Temporizador de foco (Pomodoro)',
            desc: 'Exibe o botão do temporizador na barra superior para sessões cronometradas.',
            control: switchControl({
              checked: isViewEnabled('focusTimer'),
              label: 'Mostrar temporizador de foco',
              onChange: (v) => updateViewSetting('focusTimer', v),
            }),
          }),
        },
        {
          title: 'Status de estudo na árvore',
          desc: 'Mostra o ícone de concluído ao lado dos materiais finalizados.',
          keywords: 'status concluido check arvore arquivos estudo vista',
          render: () => settingRow({
            title: 'Status de estudo na árvore',
            badge: !hasFeature('studyStatus') ? 'Modo Estudo' : '',
            desc: 'Mostra o marcador de concluído ao lado dos arquivos na barra lateral.',
            control: switchControl({
              checked: isViewEnabled('studyStatus'),
              label: 'Mostrar status de estudo na árvore',
              onChange: (v) => updateViewSetting('studyStatus', v),
            }),
          }),
        },
        {
          title: 'Emojis nas cadeiras',
          desc: 'Exibe os emojis personalizados das cadeiras na árvore de arquivos.',
          keywords: 'emoji icone cadeiras pastas barra lateral',
          render: () => settingRow({
            title: 'Emojis nas cadeiras',
            badge: !mode.useSubjectEmoji ? 'Modo Estudo' : '',
            desc: 'Exibe o emoji de cada cadeira na barra lateral em vez do ícone de pasta.',
            control: switchControl({
              checked: isViewEnabled('subjectEmojis'),
              label: 'Mostrar emojis nas cadeiras',
              onChange: (v) => updateViewSetting('subjectEmojis', v),
            }),
          }),
        },
        {
          title: 'Notificações de conquista',
          desc: 'Mostra avisos ao cumprir a meta diária, subir de nível ou desbloquear conquistas.',
          keywords: 'notificacoes toast conquista meta diaria nivel celebracao',
          render: () => settingRow({
            title: 'Notificações de conquista',
            badge: !inStudy ? 'Modo Estudo' : '',
            desc: 'Exibe avisos ao bater a meta diária, subir de nível ou ganhar conquistas.',
            control: switchControl({
              checked: isViewEnabled('celebrations'),
              label: 'Mostrar notificações de conquista',
              onChange: (v) => updateViewSetting('celebrations', v),
            }),
          }),
        },
      ],
    },
    {
      id: 'study',
      group: 1,
      label: 'Estudo e foco',
      icon: 'target',
      items: [
        {
          title: 'Meta diária de XP',
          desc: 'Uma revisão vale até 10 XP, um acerto no quiz 12 XP e cada minuto de estudo 1 XP.',
          keywords: 'meta diaria xp objetivo pontos estudo',
          render: () => settingRow({
            title: 'Meta diária',
            badge: !inStudy ? 'Modo Estudo' : '',
            desc: 'Revisão vale até 10 XP, acerto no quiz 12 XP e cada minuto de estudo 1 XP.',
            control: segmented(
              [30, 60, 100, 150].map((n) => ({ value: n, label: `${n} XP` })),
              s.dailyGoalXp || 60,
              (v) => updateSettings({ dailyGoalXp: v }),
            ),
          }),
        },
        {
          title: 'Duração padrão do foco',
          desc: 'Tempo inicial do temporizador Pomodoro ao abrir o aplicativo.',
          keywords: 'pomodoro foco duracao minutos tempo 25 50 15',
          render: () => settingRow({
            title: 'Duração padrão do foco',
            desc: 'Tempo padrão das sessões do temporizador na barra superior.',
            control: segmented(
              [15, 25, 50].map((m) => ({ value: m, label: `${m} min` })),
              s.focusMinutes || 25,
              (v) => updateSettings({ focusMinutes: v }),
            ),
          }),
        },
        {
          title: 'Contador automático de tempo',
          desc: 'Registra automaticamente os minutos de estudo enquanto um material está aberto e em foco.',
          keywords: 'tempo estudo contador automatico minutos estatisticas',
          render: () => settingRow({
            title: 'Contador automático de tempo',
            badge: !hasFeature('studyTimer') ? 'Modo Estudo' : '',
            desc: 'Conta minutos de estudo automaticamente com a janela em foco e atividade recente.',
            control: switchControl({
              checked: isViewEnabled('studyTimer'),
              label: 'Ativar contador automático de tempo de estudo',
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
          title: `Gerir ${mode.folderLabel.toLowerCase()}`,
          desc: 'Personalize nome, emoji, cor ou crie uma nova pasta no espaço ativo.',
          keywords: 'cadeiras projetos materias pastas cores emoji renomear gerir criar',
          render: () => {
            const box = h('div', { class: 'settings-subjects' });
            if (s.vaultPath) {
              const nameInput = h('input', {
                class: 'input',
                placeholder: `Nova ${mode.itemLabel.toLowerCase()}…`,
                'aria-label': `Nome da nova ${mode.itemLabel.toLowerCase()}`,
              });
              const createBtn = h('button', { type: 'button', class: 'btn primary', onClick: () => submitNew() }, ico('plus', 13), 'Criar');
              const submitNew = async () => {
                const name = nameInput.value.trim();
                if (!name) return;
                createBtn.disabled = true;
                try {
                  await api.vault.createFolder('', name);
                  nameInput.value = '';
                  await onReloadSubjects();
                  toast(`${mode.itemLabel} "${name}" criada.`, { kind: 'success' });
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
                  ? `As subpastas aparecem aqui quando a ${mode.rootLabel} tiver pastas.`
                  : 'Abra um espaço para personalizar suas pastas e cores.'));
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
                  'aria-label': `Emoji de ${id}`,
                  onInput: (e) => save({ emoji: e.target.value.trim() }),
                }) : '',
                h('div', { class: 'grow' },
                  h('input', {
                    class: 'input',
                    value: sub.name,
                    'aria-label': `Nome de ${id}`,
                    onInput: (e) => save({ name: e.target.value.trim() }),
                  }),
                  h('span', { class: 'muted small' }, `Pasta: ${id}`)),
                h('div', { class: 'swatches', role: 'radiogroup', 'aria-label': `Cor de ${id}` },
                  SUBJECT_COLORS.map((c, i) => h('button', {
                    type: 'button',
                    class: `swatch ${sub.color === c ? 'on' : ''}`,
                    style: { background: c },
                    role: 'radio',
                    'aria-checked': String(sub.color === c),
                    'aria-label': `Cor ${i + 1}`,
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
      label: 'Espaço e arquivos',
      icon: 'grid',
      items: [
        {
          title: sp ? `Espaço · ${sp.name}` : `Pasta de ${mode.singular}`,
          desc: s.vaultPath || 'Nenhuma pasta escolhida',
          keywords: 'espaco pasta vault diretorio trocar alterar arquivos',
          render: () => settingRow({
            title: sp ? `${sp.name} (${mode.label})` : `Pasta de ${mode.singular}`,
            desc: s.vaultPath
              ? `${s.vaultPath} — o Lumen nunca altera os seus arquivos originais sem pedir.`
              : 'Nenhum espaço selecionado no momento.',
            control: h('div', { class: 'row' },
              h('button', {
                type: 'button',
                class: 'btn',
                onClick: () => { onClose(); window.dispatchEvent(new CustomEvent('lumen:open-hub')); },
              }, 'Trocar espaço…'),
              sp ? h('button', { type: 'button', class: 'btn', onClick: chooseVault }, 'Alterar pasta…') : ''),
          }),
        },
        {
          title: 'Pastas e arquivos ocultos',
          desc: 'Nomes separados por vírgula que não aparecem na árvore nem na busca.',
          keywords: 'ocultos ignorar ignoreNames pastas arquivos filtro',
          render: () => settingRow({
            title: 'Pastas e arquivos ocultos',
            desc: 'Nomes exatos separados por vírgula ignorados pelo Lumen.',
            stacked: true,
            control: h('textarea', {
              class: 'textarea',
              rows: 2,
              value: (s.ignoreNames || []).join(', '),
              onChange: (e) => {
                updateSettings({ ignoreNames: e.target.value.split(',').map((x) => x.trim()).filter(Boolean) });
                toast('Lista atualizada. Reabra o app para recarregar a árvore.', { kind: 'success' });
              },
            }),
          }),
        },
        {
          title: 'Caminhos ocultos',
          desc: `Caminhos relativos à ${mode.rootLabel}, separados por vírgula.`,
          keywords: 'caminhos ocultos ignorePaths ignorar relativo',
          render: () => settingRow({
            title: 'Caminhos ocultos',
            desc: `Relativos à ${mode.rootLabel}, separados por vírgula.`,
            stacked: true,
            control: h('input', {
              class: 'input',
              value: (s.ignorePaths || []).join(', '),
              onChange: (e) => {
                updateSettings({ ignorePaths: e.target.value.split(',').map((x) => x.trim()).filter(Boolean) });
                toast('Lista atualizada. Reabra o app para recarregar a árvore.', { kind: 'success' });
              },
            }),
          }),
        },
      ],
    },
    {
      id: 'ai',
      group: 2,
      label: 'IA e Agente',
      icon: 'sparkles',
      items: [
        {
          title: 'Provedor de IA local',
          desc: 'Escolha qual agente usar no assistente e na geração de resumos, flashcards e quizzes.',
          keywords: 'ia agy antigravity claude opencode provedor cli status assistente gratis gratuito',
          render: () => settingRow({
            title: 'Provedor de IA',
            desc: 'Automático escolhe o melhor agente disponível (Antigravity, Claude ou OpenCode). Trocar reinicia a sessão do assistente.',
            control: segmented(
              [
                { value: 'auto', label: 'Automático' },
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
          desc: 'Status e autenticação do Antigravity CLI (conta Google ou chave de API).',
          keywords: 'ia agy antigravity cli status conectar login google api key',
          render: () => {
            const agy = state.ai.agy || {};
            const installed = Boolean(agy.installed ?? state.ai.providers?.agy ?? (state.ai.available && state.ai.provider === 'agy'));
            const authenticated = Boolean(agy.authenticated);
            const methodLabel = agy.authMethod === 'api-key'
              ? 'Conectado via chave de API'
              : agy.authMethod === 'oauth'
                ? 'Conectado via Google'
                : null;

            if (!installed && !authenticated) {
              return settingRow({
                title: 'Antigravity CLI (agy) não encontrado',
                desc: 'Instale o CLI ou conecte com sua chave de API do Gemini.',
                control: h('div', { class: 'row' },
                  h('span', { class: 'pill warn' }, 'Indisponível'),
                  h('button', {
                    type: 'button',
                    class: 'btn small',
                    onClick: () => openAgyAuthModal({ focusKey: true }),
                  }, 'Inserir chave API…')),
              });
            }

            if (!authenticated) {
              return settingRow({
                title: 'Antigravity pronto para conectar',
                desc: 'Entre com sua conta Google ou insira uma chave de API para ativar o assistente.',
                control: h('div', { class: 'row' },
                  h('span', { class: 'pill warn' }, 'Não conectado'),
                  h('button', {
                    type: 'button',
                    class: 'btn primary small',
                    onClick: () => openAgyAuthModal(),
                  }, 'Conectar…')),
              });
            }

            return settingRow({
              title: 'Antigravity conectado',
              desc: `${methodLabel ? `${methodLabel} · ` : ''}Ativo para o assistente e geração de resumos, flashcards e quizzes.`,
              control: h('div', { class: 'row' },
                h('span', { class: 'pill ok' }, 'Conectado'),
                h('button', {
                  type: 'button',
                  class: 'btn small',
                  onClick: () => openAgyAuthModal(),
                }, 'Trocar conta'),
                h('button', {
                  type: 'button',
                  class: 'btn ghost small danger-text',
                  onClick: async () => {
                    try {
                      await api.agent.logout();
                      await refreshAiStatus();
                      toast('Antigravity desconectado.');
                    } catch (err) {
                      toast(err.message, { kind: 'error' });
                    }
                  },
                }, 'Desconectar')),
            });
          },
        },
        {
          title: 'Claude Code (claude)',
          desc: 'Status do Claude Code CLI instalado na máquina para usar sua conta Claude direto no Lumen.',
          keywords: 'ia claude code cli anthropic status conectar login',
          render: () => {
            const ok = Boolean(state.ai.providers?.claude);
            return settingRow({
              title: ok ? 'Claude Code (claude) detectado' : 'Claude Code (claude) não encontrado',
              desc: ok
                ? 'Disponível para conversar sobre suas pastas e gerar resumos, flashcards e quizzes com sua conta Claude.'
                : 'Instale o Claude Code (claude) e faça login no terminal para usar sua conta Claude dentro do Lumen.',
              control: h('span', { class: `pill ${ok ? 'ok' : 'warn'}` }, ok ? 'Disponível' : 'Indisponível'),
            });
          },
        },
        {
          title: 'OpenCode CLI (opencode)',
          desc: 'Status do agente padrão gratuito (OpenCode) instalado na máquina.',
          keywords: 'ia opencode cli status gratuito free modelos acp agente padrao instalar',
          render: () => {
            const ok = Boolean(state.ai.providers?.opencode);
            if (ok) {
              return settingRow({
                title: 'OpenCode CLI (opencode) detectado',
                desc: 'Disponível via ACP e CLI para rodar os modelos configurados no seu OpenCode.',
                control: h('span', { class: 'pill ok' }, 'Disponível'),
              });
            }
            const installBtn = h('button', {
              type: 'button',
              class: 'btn primary small',
              onClick: async () => {
                installBtn.disabled = true;
                installBtn.textContent = 'Instalando agente padrão…';
                try {
                  await api.ai.installOpenCode();
                  await refreshAiStatus();
                  updateSettings({ aiProvider: 'opencode' });
                  toast('Agente padrão (OpenCode) instalado e pronto!', { kind: 'success' });
                } catch (err) {
                  toast(err.message || 'Não foi possível instalar o OpenCode.', { kind: 'error' });
                  installBtn.disabled = false;
                  installBtn.textContent = 'Instalar agente padrão';
                }
              },
            }, 'Instalar agente padrão');
            return settingRow({
              title: 'OpenCode CLI (opencode) não encontrado',
              desc: 'Instale o agente padrão gratuito automaticamente para usar o assistente no Lumen.',
              control: h('div', { class: 'row' },
                h('span', { class: 'pill warn' }, 'Indisponível'),
                installBtn),
            });
          },
        },
        {
          title: 'Modelo padrão',
          desc: 'Modelo usado pelo provedor ativo (Claude, Antigravity ou OpenCode).',
          keywords: 'modelo gemini flash claude sonnet haiku opencode ia aiModel opencodeModel',
          render: () => {
            const usingOpenCode = s.aiProvider === 'opencode' || (s.aiProvider !== 'agy' && s.aiProvider !== 'claude' && state.ai.provider === 'opencode');
            if (usingOpenCode) {
              const sel = h('select', {
                class: 'select',
                'aria-label': 'Modelo padrão do OpenCode',
                onChange: () => updateSettings({ opencodeModel: sel.value }),
              }, h('option', { value: '', selected: !s.opencodeModel }, 'Padrão do OpenCode'));
              if (s.opencodeModel) sel.append(h('option', { value: s.opencodeModel, selected: true }, s.opencodeModel));
              api.ai.models?.().then((models) => {
                if (!sel.isConnected || !Array.isArray(models) || !models.length) return;
                const cur = state.data.settings.opencodeModel || '';
                clear(sel).append(
                  h('option', { value: '', selected: !cur }, 'Padrão do OpenCode'),
                  ...models.map((m) => h('option', { value: m, selected: m === cur }, m)),
                );
              }).catch(() => {});
              return settingRow({
                title: 'Modelo padrão (OpenCode)',
                desc: 'Lista obtida de `opencode models`. Deixe no padrão para usar o modelo configurado no OpenCode.',
                control: sel,
              });
            }
            const usingClaude = s.aiProvider === 'claude' || (s.aiProvider !== 'agy' && s.aiProvider !== 'opencode' && state.ai.provider === 'claude');
            if (usingClaude) {
              return settingRow({
                title: 'Modelo padrão (Claude)',
                desc: 'Claude Haiku é mais rápido; Claude Sonnet escreve respostas e perguntas mais elaboradas.',
                control: segmented(
                  [{ value: 'fast', label: 'Claude Haiku' }, { value: 'quality', label: 'Claude Sonnet' }],
                  s.aiModel === 'fast' ? 'fast' : 'quality',
                  (v) => updateSettings({ aiModel: v }),
                ),
              });
            }
            return settingRow({
              title: 'Modelo padrão (Antigravity)',
              desc: 'Gemini Flash é mais rápido; Claude Sonnet escreve perguntas mais elaboradas.',
              control: segmented(
                [{ value: 'fast', label: 'Gemini Flash' }, { value: 'quality', label: 'Claude Sonnet' }],
                s.aiModel === 'sonnet' || s.aiModel === 'quality' ? 'quality' : 'fast',
                (v) => updateSettings({ aiModel: v }),
              ),
            });
          },
        },
        {
          title: 'Aviso antes de enviar conteúdo',
          desc: 'Pede confirmação antes de enviar um arquivo para o provedor do modelo.',
          keywords: 'aviso privacidade consentimento enviar conteudo ia',
          render: () => settingRow({
            title: 'Aviso antes de enviar conteúdo',
            desc: 'Mostra uma confirmação antes de enviar o texto do arquivo ao modelo de IA.',
            control: switchControl({
              checked: !s.aiConsent,
              label: 'Mostrar aviso antes de enviar conteúdo à IA',
              onChange: (showWarning) => updateSettings({ aiConsent: !showWarning }),
            }),
          }),
        },
        {
          title: 'Portais conectados (Web)',
          desc: 'Sessões salvas de sites educacionais (como Cisco NetAcad) usadas pelo assistente para baixar materiais.',
          keywords: 'portal web netacad login sessao cookies baixar materiais scrape',
          render: () => {
            const box = h('div', { class: 'web-portals-box' }, h('span', { class: 'muted small' }, 'Carregando…'));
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
                  box.append(h('span', { class: 'muted small' }, 'Nenhum portal conectado'));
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
                        title: `Desconectar ${item.origin}`,
                        onClick: async () => {
                          await api.web.disconnect(item.origin);
                          toast(`Sessão de ${item.label} encerrada.`);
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
                          toast(`Dica de navegação de ${hintRec.domain} removida.`);
                          load();
                        },
                      }, 'Limpar dica'))));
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
                          toast(`Dica de navegação de ${hintRec.domain} removida.`);
                          load();
                        },
                      }, 'Limpar dica'))));
                }
              }).catch(() => {
                if (box.isConnected) clear(box).append(h('span', { class: 'muted small' }, 'Indisponível'));
              });
            };
            load();
            return settingRow({
              title: 'Portais web conectados',
              desc: 'Quando o assistente busca materiais em um site autenticado, a sessão (SSO/2FA) e eventuais dicas de navegação ficam salvas com segurança aqui.',
              control: box,
            });
          },
        },
        {
          title: 'Outros agentes (MCP)',
          desc: 'Ligue o Claude Code, o Cursor ou outro agente à sua pasta de estudo.',
          keywords: 'mcp agente claude code cursor servidor externo',
          render: () => settingRow({
            title: 'Outros agentes (MCP)',
            desc: 'Ligue o Claude Code, o Cursor ou outro agente à sua pasta para criar flashcards e quizzes.',
            control: h('button', {
              type: 'button',
              class: 'btn',
              onClick: () => { onClose(); openView('agent'); },
            }, 'Configurar'),
          }),
        },
      ],
    },
    {
      id: 'app',
      group: 3,
      label: 'Aplicativo',
      icon: 'info',
      items: [
        {
          title: 'Atualizações automáticas',
          desc: 'Verifica novas versões do Lumen no GitHub.',
          keywords: 'atualizacao update versao github reiniciar',
          render: () => {
            const st = updateState.status?.state || 'idle';
            const info = {
              disabled: ['Atualização automática desligada', 'Só funciona no Lumen instalado (gerado com npm run dist).'],
              checking: ['Procurando atualizações…', 'Consultando o GitHub.'],
              preparing: ['Preparando a versão nova…', 'Roda em segundo plano; você pode continuar usando o app.'],
              ready: ['Nova versão pronta', updateState.status?.message || 'Reinicie o Lumen para usar a versão nova.'],
              error: ['Não foi possível atualizar', updateState.status?.error || 'Erro desconhecido.'],
              idle: [updateState.status?.upToDate ? 'O Lumen está atualizado' : 'Atualização automática ligada', 'O Lumen procura versões novas ao abrir e a cada 30 minutos.'],
            }[st] || ['', ''];
            const pill = { ready: ['ok', 'Disponível'], error: ['warn', 'Erro'], disabled: ['warn', 'Desligada'], preparing: ['', 'Preparando'], checking: ['', 'Procurando'] }[st]
              || (updateState.status?.upToDate ? ['ok', 'Atualizado'] : null);
            return settingRow({
              title: info[0],
              desc: info[1],
              control: pill ? h('span', { class: `pill ${pill[0]}` }, pill[1]) : '',
            });
          },
        },
        {
          title: 'Versão instalada',
          desc: 'Commit atual e ação para procurar ou aplicar atualizações.',
          keywords: 'versao commit build procurar atualizacoes',
          render: () => {
            const st = updateState.status?.state || 'idle';
            const short = updateState.status?.current ? updateState.status.current.slice(0, 7) : null;
            const built = updateState.status?.builtAt ? new Date(updateState.status.builtAt).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : null;
            const busy = st === 'checking' || st === 'preparing';
            const action = st === 'ready'
              ? h('button', { type: 'button', class: 'btn primary', disabled: updateState.applying, onClick: onApplyUpdate },
                ico('refresh', 13), updateState.applying ? 'Reiniciando…' : 'Reiniciar e atualizar')
              : h('button', { type: 'button', class: 'btn', disabled: busy || st === 'disabled', onClick: onCheckUpdate },
                busy ? h('span', { class: 'spinner small' }) : ico('refresh', 13), 'Procurar atualizações');
            return settingRow({
              title: 'Versão instalada',
              desc: short ? `Commit ${short}${built ? ` · gerada em ${built}` : ''}` : 'Modo de desenvolvimento',
              control: action,
            });
          },
        },
        {
          title: 'Local dos dados',
          desc: 'Os dados de estudo, configurações e histórico ficam salvos localmente no seu Mac.',
          keywords: 'dados json armazenamento arquivo local backup userData',
          render: () => settingRow({
            title: 'Armazenamento local',
            desc: '~/Library/Application Support/Lumen/lumen-data.json',
          }),
        },
        {
          title: 'Boas-vindas',
          desc: 'Rever a introdução inicial do Lumen.',
          keywords: 'onboarding boas vindas introducao tutorial guia inicial',
          render: () => settingRow({
            title: 'Boas-vindas',
            desc: 'Rever o guia rápido apresentado no primeiro uso.',
            control: h('button', {
              type: 'button',
              class: 'btn',
              onClick: () => {
                onClose();
                window.dispatchEvent(new CustomEvent('lumen:open-onboarding'));
              },
            }, ico('sparkles', 13), 'Abrir boas-vindas'),
          }),
        },
      ],
    },
    {
      id: 'help',
      group: 3,
      label: 'Ajuda',
      icon: 'quiz',
      items: [
        {
          title: 'Assistente de dúvidas do Lumen',
          desc: 'Chat exclusivo para responder dúvidas sobre funcionalidades, atalhos e uso do app.',
          keywords: 'ajuda help duvidas assistente chat atalhos como usar',
          render: () => renderHelpChat(),
        },
      ],
    },
  ];
}

const helpMessages = [
  {
    role: 'assistant',
    text: 'Olá! Sou o assistente de ajuda do **Lumen**. Respondo apenas dúvidas sobre funcionalidades, atalhos e uso do aplicativo. Como posso ajudar?',
  },
];

function renderHelpChat() {
  let busy = false;
  const list = h('div', { class: 'help-chat-list' });
  const input = h('textarea', {
    class: 'textarea help-chat-input',
    rows: 2,
    placeholder: 'Pergunte algo sobre o Lumen (ex.: como fixar abas, apagar pastas de exemplo…)',
  });
  const sendBtn = h('button', { type: 'button', class: 'btn primary small' }, 'Perguntar');

  const suggestions = [
    'Como fixar uma aba?',
    'Posso apagar as pastas de exemplo?',
    'Como funcionam os flashcards?',
    'Como conectar meu agente?',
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
      list.append(h('div', { class: 'help-chat-msg assistant' }, h('span', { class: 'muted small' }, 'Pensando…')));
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
      helpMessages.push({ role: 'assistant', text: res?.answer || 'Não consegui responder agora.' });
    } catch (err) {
      helpMessages.push({ role: 'assistant', text: `Não foi possível consultar a ajuda: ${err.message}` });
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
      h('span', null, 'Este chat responde apenas dúvidas sobre o Lumen e não executa outras tarefas.')),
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
    placeholder: 'Buscar',
    'aria-label': 'Buscar configurações',
    onInput: (e) => { searchQuery = e.target.value; paintContent(); },
  });
  const navList = h('nav', { class: 'settings-nav', 'aria-label': 'Seções de configurações' });
  const contentArea = h('div', { class: 'settings-content' });

  const header = h('header', { class: 'settings-header' },
    h('h1', { id: 'settings-modal-title' }, 'Configurações'),
    h('button', {
      type: 'button',
      class: 'icon-btn settings-close',
      title: 'Fechar (Esc)',
      'aria-label': 'Fechar configurações',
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
          h('p', { class: 'muted' }, `Nenhuma configuração encontrada para "${searchQuery.trim()}".`)));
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
