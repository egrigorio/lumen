// Configurações: pasta de estudo, meta diária, aparência, cadeiras e geração com IA.
import { h, clear, ico, segmented, toast, debounce } from '../dom.js';
import { state, on, subject, getSubjectIds, updateSettings, updateSubject, SUBJECT_COLORS } from '../state.js';

const api = window.lumen;

export async function chooseVault() {
  const dir = await api.vault.choose();
  if (!dir) return false;
  updateSettings({ vaultPath: dir });
  // O processo principal reconfigura o vault ao salvar; recarregar garante um estado limpo.
  await api.data.save(state.data);
  location.reload();
  return true;
}

export function renderSettings(container) {
  const page = h('div', { class: 'page narrow' });
  container.append(page);
  const paint = () => {
    clear(page);
    const s = state.data.settings;
    page.append(h('header', { class: 'page-header' }, h('div', null, h('h1', null, 'Configurações'))));

    page.append(h('section', { class: 'card form' }, h('h2', { class: 'card-title' }, 'Pasta de estudo'),
      h('div', { class: 'form-row' }, h('div', null, h('strong', null, s.vaultPath || 'Nenhuma pasta escolhida'),
        h('p', { class: 'muted small' }, 'Cada subpasta de primeiro nível é uma cadeira. O Lumen só cria e edita notas Markdown; os outros arquivos nunca são alterados.')),
      h('button', { class: 'btn', onClick: chooseVault }, 'Alterar…')),
      h('label', { class: 'field' }, h('span', null, 'Pastas e arquivos ocultos (nomes separados por vírgula)'),
        h('textarea', { class: 'textarea', rows: 2, value: s.ignoreNames.join(', '), onChange: (e) => {
          updateSettings({ ignoreNames: e.target.value.split(',').map((x) => x.trim()).filter(Boolean) });
          toast('Lista atualizada. Reabra o app para recarregar a árvore.', { kind: 'success' });
        } })),
      h('label', { class: 'field' }, h('span', null, 'Caminhos ocultos (relativos à pasta de estudo, separados por vírgula)'),
        h('input', { class: 'input', value: s.ignorePaths.join(', '), onChange: (e) => {
          updateSettings({ ignorePaths: e.target.value.split(',').map((x) => x.trim()).filter(Boolean) });
          toast('Lista atualizada. Reabra o app para recarregar a árvore.', { kind: 'success' });
        } }))));

    page.append(h('section', { class: 'card form' }, h('h2', { class: 'card-title' }, 'Estudo'),
      h('div', { class: 'form-row' }, h('div', null, h('strong', null, 'Meta diária'), h('p', { class: 'muted small' }, 'Uma revisão vale até 10 XP, uma resposta certa em um quiz 12 XP e cada minuto de estudo 1 XP.')),
        segmented([30, 60, 100, 150].map((n) => ({ value: n, label: `${n} XP` })), s.dailyGoalXp, (v) => updateSettings({ dailyGoalXp: v }))),
      h('div', { class: 'form-row' }, h('div', null, h('strong', null, 'Aparência')),
        segmented([{ value: 'auto', label: 'Automática' }, { value: 'light', label: 'Clara', icon: 'sun' }, { value: 'dark', label: 'Escura', icon: 'moon' }], s.theme, (v) => updateSettings({ theme: v })))));

    const subjects = h('div', { class: 'subject-list' });
    for (const id of getSubjectIds()) {
      const sub = subject(id);
      const save = debounce((patch) => updateSubject(id, patch), 300);
      subjects.append(h('div', { class: 'subject-edit' },
        h('input', { class: 'input emoji', value: sub.emoji, maxLength: 4, 'aria-label': `Emoji de ${id}`, onInput: (e) => save({ emoji: e.target.value.trim() }) }),
        h('div', { class: 'grow' },
          h('input', { class: 'input', value: sub.name, 'aria-label': `Nome de ${id}`, onInput: (e) => save({ name: e.target.value.trim() }) }),
          h('span', { class: 'muted small' }, `Pasta: ${id}`)),
        h('div', { class: 'swatches', role: 'radiogroup', 'aria-label': `Cor de ${id}` }, SUBJECT_COLORS.map((c, i) =>
          h('button', { class: `swatch ${sub.color === c ? 'on' : ''}`, style: { background: c }, role: 'radio', 'aria-checked': String(sub.color === c), 'aria-label': `Cor ${i + 1}`,
            onClick: () => { updateSubject(id, { color: c }); paint(); } })))));
    }
    page.append(h('section', { class: 'card form' }, h('h2', { class: 'card-title' }, 'Cadeiras'),
      getSubjectIds().length ? subjects : h('p', { class: 'muted' }, 'As cadeiras aparecem aqui quando a pasta de estudo tiver subpastas.')));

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
        segmented([{ value: false, label: 'Mostrar' }, { value: true, label: 'Ocultar' }], Boolean(s.aiConsent), (v) => updateSettings({ aiConsent: v })))));

    page.append(h('p', { class: 'muted small center' }, ico('info', 12), ' Os dados de estudo ficam em ~/Library/Application Support/Lumen/lumen-data.json'));
  };
  paint();
  const off = on('index', paint);
  return () => off();
}
