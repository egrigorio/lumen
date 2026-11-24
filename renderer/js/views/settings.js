// Configurações: pasta do espaço, meta diária (no modo estudo), aparência, pastas, geração com IA e atualizações.
import { h, clear, ico, segmented, toast, debounce } from '../dom.js';
import { state, on, subject, getSubjectIds, updateSettings, updateSubject, SUBJECT_COLORS, activeSpace, activeMode, hasFeature, updateSpace } from '../state.js';
import { openView } from '../router.js';

const api = window.lumen;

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

export function renderSettings(container) {
  const page = h('div', { class: 'page narrow' });
  container.append(page);
  const updateSection = h('section', { class: 'card form' });
  const offUpdate = watchUpdates(updateSection);
  const paint = () => {
    clear(page);
    const s = state.data.settings;
    const mode = activeMode();
    const sp = activeSpace();
    page.append(h('header', { class: 'page-header' }, h('div', null, h('h1', null, 'Configurações'))));

    page.append(h('section', { class: 'card form' }, h('h2', { class: 'card-title' }, sp ? `Espaço · ${sp.name} (${mode.label})` : `Pasta de ${mode.singular}`),
      h('div', { class: 'form-row' }, h('div', null, h('strong', null, s.vaultPath || 'Nenhuma pasta escolhida'),
        h('p', { class: 'muted small' }, `Cada subpasta de primeiro nível é ${mode.id === 'study' ? 'uma cadeira' : 'um projeto'}. O Lumen nunca altera os seus arquivos originais sem pedir.`)),
      h('div', { class: 'row' },
        h('button', { class: 'btn', onClick: () => window.dispatchEvent(new CustomEvent('lumen:open-hub')) }, 'Trocar espaço…'),
        h('button', { class: 'btn', onClick: chooseVault }, 'Alterar…'))),
      h('label', { class: 'field' }, h('span', null, 'Pastas e arquivos ocultos (nomes separados por vírgula)'),
        h('textarea', { class: 'textarea', rows: 2, value: s.ignoreNames.join(', '), onChange: (e) => {
          updateSettings({ ignoreNames: e.target.value.split(',').map((x) => x.trim()).filter(Boolean) });
          toast('Lista atualizada. Reabra o app para recarregar a árvore.', { kind: 'success' });
        } })),
      h('label', { class: 'field' }, h('span', null, `Caminhos ocultos (relativos à ${mode.rootLabel}, separados por vírgula)`),
        h('input', { class: 'input', value: s.ignorePaths.join(', '), onChange: (e) => {
          updateSettings({ ignorePaths: e.target.value.split(',').map((x) => x.trim()).filter(Boolean) });
          toast('Lista atualizada. Reabra o app para recarregar a árvore.', { kind: 'success' });
        } }))));

    page.append(h('section', { class: 'card form' }, h('h2', { class: 'card-title' }, mode.label),
      hasFeature('gamification') ? h('div', { class: 'form-row' }, h('div', null, h('strong', null, 'Meta diária'), h('p', { class: 'muted small' }, 'Uma revisão vale até 10 XP, uma resposta certa em um quiz 12 XP e cada minuto de estudo 1 XP.')),
        segmented([30, 60, 100, 150].map((n) => ({ value: n, label: `${n} XP` })), s.dailyGoalXp, (v) => updateSettings({ dailyGoalXp: v }))) : '',
      h('div', { class: 'form-row' }, h('div', null, h('strong', null, 'Aparência')),
        segmented([{ value: 'auto', label: 'Automática' }, { value: 'light', label: 'Clara', icon: 'sun' }, { value: 'dark', label: 'Escura', icon: 'moon' }], s.theme, (v) => updateSettings({ theme: v })))));

    const subjects = h('div', { class: 'subject-list' });
    for (const id of getSubjectIds()) {
      const sub = subject(id);
      const save = debounce((patch) => updateSubject(id, patch), 300);
      subjects.append(h('div', { class: 'subject-edit' },
        mode.useSubjectEmoji ? h('input', { class: 'input emoji', value: sub.emoji, maxLength: 4, 'aria-label': `Emoji de ${id}`, onInput: (e) => save({ emoji: e.target.value.trim() }) }) : '',
        h('div', { class: 'grow' },
          h('input', { class: 'input', value: sub.name, 'aria-label': `Nome de ${id}`, onInput: (e) => save({ name: e.target.value.trim() }) }),
          h('span', { class: 'muted small' }, `Pasta: ${id}`)),
        h('div', { class: 'swatches', role: 'radiogroup', 'aria-label': `Cor de ${id}` }, SUBJECT_COLORS.map((c, i) =>
          h('button', { class: `swatch ${sub.color === c ? 'on' : ''}`, style: { background: c }, role: 'radio', 'aria-checked': String(sub.color === c), 'aria-label': `Cor ${i + 1}`,
            onClick: () => { updateSubject(id, { color: c }); paint(); } })))));
    }
    page.append(h('section', { class: 'card form' }, h('h2', { class: 'card-title' }, mode.folderLabel),
      getSubjectIds().length ? subjects : h('p', { class: 'muted' }, `As subpastas aparecem aqui quando a ${mode.rootLabel} tiver pastas.`)));

    page.append(h('section', { class: 'card form' }, h('h2', { class: 'card-title' }, 'Geração com IA (agy)'),
      h('div', { class: 'form-row' }, h('div', null,
        h('strong', null, state.ai.available ? 'Antigravity CLI (agy) detectado' : 'Antigravity CLI (agy) não encontrado'),
        h('p', { class: 'muted small' }, state.ai.available
          ? 'Resumos, flashcards e quizzes são gerados com a sua sessão do agy. O conteúdo do arquivo escolhido é enviado ao provedor do modelo (Google ou Anthropic).'
          : 'Instale o Antigravity CLI (agy) e entre na sua conta para gerar resumos, flashcards e quizzes a partir dos seus materiais.')),
      h('span', { class: `pill ${state.ai.available ? 'ok' : 'warn'}` }, state.ai.available ? 'Disponível' : 'Indisponível')),
      h('div', { class: 'form-row' }, h('div', null, h('strong', null, 'Modelo'), h('p', { class: 'muted small' }, 'Gemini Flash é mais rápido; Claude Sonnet escreve perguntas mais elaboradas.')),
        segmented([{ value: 'fast', label: 'Gemini Flash' }, { value: 'quality', label: 'Claude Sonnet' }], s.aiModel === 'sonnet' || s.aiModel === 'quality' ? 'quality' : 'fast', (v) => updateSettings({ aiModel: v }))),
      h('div', { class: 'form-row' }, h('div', null, h('strong', null, 'Aviso antes de enviar conteúdo')),
        segmented([{ value: false, label: 'Mostrar' }, { value: true, label: 'Ocultar' }], Boolean(s.aiConsent), (v) => updateSettings({ aiConsent: v }))),
      h('div', { class: 'form-row' }, h('div', null, h('strong', null, 'Outros agentes (MCP)'), h('p', { class: 'muted small' }, 'Ligue o Claude Code, o Cursor ou outro agente à sua pasta de estudo para criar flashcards e quizzes.')),
        h('button', { class: 'btn small', onClick: () => openView('agent') }, 'Configurar'))));

    page.append(updateSection);
    page.append(h('p', { class: 'muted small center' }, ico('info', 12), ' Os dados de estudo ficam em ~/Library/Application Support/Lumen/lumen-data.json'));
  };
  paint();
  const off = on('index', paint);
  return () => { off(); offUpdate(); };
}

// ---------- Atualizações (ver main/updater.js) ----------
// Mostra a versão instalada e o estado do atualizador; "Procurar atualizações" verifica o GitHub e, se houver
// versão nova, ela é preparada em segundo plano e o botão vira "Reiniciar e atualizar".
function watchUpdates(section) {
  let status = null;
  let applying = false;
  const paint = () => {
    const st = status?.state || 'idle';
    const short = status?.current ? status.current.slice(0, 7) : null;
    const built = status?.builtAt ? new Date(status.builtAt).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : null;
    const info = {
      disabled: ['Atualização automática desligada', 'Só funciona no Lumen instalado (gerado com npm run dist).'],
      checking: ['Procurando atualizações…', 'Consultando o GitHub.'],
      preparing: ['Preparando a versão nova…', 'Isso leva alguns minutos e roda em segundo plano; pode continuar estudando.'],
      ready: ['Nova versão pronta', status?.message || 'Reinicie o Lumen para usar a versão nova.'],
      error: ['Não foi possível atualizar', status?.error || 'Erro desconhecido.'],
      idle: [status?.upToDate ? 'O Lumen está atualizado' : 'Atualização automática ligada', 'O Lumen procura versões novas ao abrir e a cada 30 minutos.'],
    }[st] || ['', ''];
    const pill = { ready: ['ok', 'Disponível'], error: ['warn', 'Erro'], disabled: ['warn', 'Desligada'], preparing: ['', 'Preparando'], checking: ['', 'Procurando'] }[st]
      || (status?.upToDate ? ['ok', 'Atualizado'] : null);
    const busy = st === 'checking' || st === 'preparing';
    const action = st === 'ready'
      ? h('button', { class: 'btn primary', disabled: applying, onClick: async () => {
        applying = true; paint();
        try { await api.update.apply(); } catch (err) { applying = false; toast(err.message, { kind: 'error', timeout: 8000 }); paint(); }
      } }, ico('refresh', 13), applying ? 'Reiniciando…' : 'Reiniciar e atualizar')
      : h('button', { class: 'btn', disabled: busy || st === 'disabled', onClick: () => {
        status = { ...status, state: 'checking' }; paint();
        api.update.check().catch((err) => toast(err.message, { kind: 'error' }));
      } }, busy ? h('span', { class: 'spinner small' }) : ico('refresh', 13), 'Procurar atualizações');
    clear(section).append(h('h2', { class: 'card-title' }, 'Atualizações'),
      h('div', { class: 'form-row' },
        h('div', null, h('strong', null, info[0]), h('p', { class: 'muted small' }, info[1])),
        pill ? h('span', { class: `pill ${pill[0]}` }, pill[1]) : ''),
      h('div', { class: 'form-row' },
        h('div', null, h('strong', null, 'Versão instalada'),
          h('p', { class: 'muted small' }, short ? `Commit ${short}${built ? ` · gerada em ${built}` : ''}` : 'Modo de desenvolvimento')),
        action));
  };
  const onStatus = (e) => { status = { ...status, ...e.detail }; paint(); };
  window.addEventListener('lumen:update', onStatus);
  api.update.status().then((s) => { status = s; paint(); }).catch(() => paint());
  paint();
  return () => window.removeEventListener('lumen:update', onStatus);
}
