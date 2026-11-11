// Diálogo "Gerar flashcards / quiz": monta um prompt para colar no agente de IA do usuário
// (que cria um conjunto JSON importado automaticamente) e, opcionalmente, gera direto com o Claude Code CLI.
import { h, clear, ico, modal, toast, uid, baseName } from './dom.js';
import { state, subjectOf, subject, addCards, addQuiz, updateSettings } from './state.js';
import { openView } from './router.js';
import { renderMarkdown } from './md.js';
import { generatePrompt, copyText } from './agent-prompts.js';

const api = window.lumen;

export function openGenerate({ path, kind = 'cards' }) {
  const sid = subjectOf(path) || '_';
  const name = baseName(path);
  const body = h('div', { class: 'gen' });
  const footer = h('div', { class: 'row end' });
  let jobId = null;
  const m = modal({
    title: kind === 'cards' ? 'Gerar flashcards' : 'Gerar quiz',
    width: 560,
    body,
    footer,
    onClose: () => { if (jobId) api.ai.cancel(jobId); },
  });

  const count = h('select', { class: 'select' }, (kind === 'cards' ? [8, 12, 20, 30] : [5, 10, 15, 20]).map((n) =>
    h('option', { value: n, selected: n === (kind === 'cards' ? 12 : 10) }, `${n} ${kind === 'cards' ? 'cartões' : 'perguntas'}`)));
  const language = h('select', { class: 'select' },
    h('option', { value: '' }, 'Idioma do material'), h('option', { value: 'português' }, 'Português'), h('option', { value: 'inglês' }, 'Inglês'));
  const focus = h('input', { class: 'input', placeholder: 'Opcional — ex.: "capítulo 3", "configurações", "perguntas de prova"' });
  const remember = h('input', { type: 'checkbox' });

  const promptBox = h('textarea', { class: 'textarea prompt-box', rows: 9, readOnly: true, 'aria-label': 'Prompt para o agente' });
  const currentPrompt = () => generatePrompt({ kind, path, count: Number(count.value), focus: focus.value.trim(), language: language.value, vaultPath: state.data.settings.vaultPath });
  const refreshPrompt = () => { promptBox.value = currentPrompt(); };
  for (const el of [count, language]) el.addEventListener('change', refreshPrompt);
  focus.addEventListener('input', refreshPrompt);

  const form = () => {
    refreshPrompt();
    clear(body).append(
      h('div', { class: 'gen-source' }, ico('file-text', 16), h('div', null, h('strong', null, name), h('div', { class: 'muted small' }, `${subject(sid).emoji} ${subject(sid).name}`))),
      h('div', { class: 'row gap' },
        h('label', { class: 'field grow' }, h('span', null, 'Quantidade'), count),
        h('label', { class: 'field grow' }, h('span', null, 'Língua'), language)),
      h('label', { class: 'field' }, h('span', null, 'Foco'), focus),
      h('label', { class: 'field' }, h('span', null, 'Prompt para o seu agente'), promptBox),
      h('p', { class: 'muted small' }, 'Copie e cole no seu agente de IA (Claude Code, Claude Desktop, Cursor…). Quando ele terminar, o conjunto aparece aqui sozinho. ',
        h('a', { class: 'inline-link', onClick: () => { m.close(); openView('agent'); } }, 'Conectar um agente')),
    );
    clear(footer).append(
      state.ai.available && h('button', { class: 'btn', title: 'Usa o Claude Code deste Mac; exige "claude" autenticado', onClick: confirmDirect }, ico('sparkles', 13), 'Gerar direto'),
      h('span', { class: 'spacer' }),
      h('button', { class: 'btn', onClick: () => m.close() }, 'Fechar'),
      h('button', { class: 'btn primary', autofocus: true, onClick: async () => {
        if (await copyText(currentPrompt())) toast('Prompt copiado. Cole no seu agente.', { kind: 'success' });
        else { promptBox.focus(); promptBox.select(); toast('Não foi possível copiar; selecione o texto e use ⌘C.', { kind: 'error' }); }
      } }, ico('copy', 13), 'Copiar prompt'));
  };

  // A geração direta envia o conteúdo do arquivo à Anthropic: pede confirmação na primeira vez.
  const confirmDirect = () => {
    if (state.data.settings.aiConsent) return run();
    clear(body).append(h('div', { class: 'notice' }, ico('info', 16),
      h('div', null,
        h('p', null, 'O conteúdo deste arquivo será enviado à Anthropic através do seu Claude Code para gerar o material. Evite arquivos com dados pessoais.'),
        h('label', { class: 'check' }, remember, 'Não avisar de novo'))));
    clear(footer).append(h('button', { class: 'btn', onClick: form }, 'Voltar'), h('button', { class: 'btn primary', onClick: run }, 'Continuar'));
    return undefined;
  };

  const run = async () => {
    if (remember.checked) updateSettings({ aiConsent: true });
    jobId = uid();
    clear(body).append(h('div', { class: 'gen-wait' }, h('div', { class: 'spinner' }),
      h('p', null, kind === 'cards' ? 'O Claude está lendo o material e escrevendo os cartões…' : 'O Claude está lendo o material e preparando o quiz…'),
      h('p', { class: 'muted small' }, 'PDFs longos podem demorar um ou dois minutos.')));
    clear(footer).append(h('button', { class: 'btn', onClick: () => m.close() }, 'Cancelar'));
    try {
      const res = await api.ai.generate({ id: jobId, kind, path, count: Number(count.value), language: language.value, focus: focus.value.trim() });
      jobId = null;
      if (!m.el.isConnected) return;
      if (kind === 'cards') reviewCards(res.cards);
      else quizDone(res);
    } catch (err) {
      jobId = null;
      if (!m.el.isConnected) return;
      clear(body).append(h('div', { class: 'notice error' }, ico('alert', 16), h('p', null, err.message)));
      clear(footer).append(h('button', { class: 'btn', onClick: () => m.close() }, 'Fechar'), h('button', { class: 'btn primary', onClick: form }, 'Tentar de novo'));
    }
  };

  const reviewCards = (cards) => {
    const checks = cards.map(() => true);
    const addBtn = h('button', { class: 'btn primary' });
    const paint = () => { const n = checks.filter(Boolean).length; addBtn.textContent = `Adicionar ${n} ${n === 1 ? 'cartão' : 'cartões'}`; addBtn.disabled = n === 0; };
    clear(body).append(h('p', { class: 'muted' }, 'Revise os cartões e desmarque os que não quiser.'),
      h('div', { class: 'gen-list' }, cards.map((c, i) => {
        const cb = h('input', { type: 'checkbox', checked: true, onChange: () => { checks[i] = cb.checked; paint(); } });
        return h('label', { class: 'gen-card' }, cb, h('div', null,
          h('div', { class: 'gen-front md', html: renderMarkdown(c.front, { inline: true }) }),
          h('div', { class: 'gen-back md muted', html: renderMarkdown(c.back) }),
          c.topic && h('span', { class: 'pill' }, c.topic)));
      })));
    addBtn.addEventListener('click', () => {
      const added = addCards(cards.filter((_, i) => checks[i]), { subjectId: sid, source: path, origin: 'ai' });
      toast(`${added} flashcards adicionados a ${subject(sid).name}`, { kind: 'success' });
      m.close();
    });
    paint();
    clear(footer).append(h('button', { class: 'btn', onClick: () => m.close() }, 'Descartar'), addBtn);
  };

  const quizDone = (res) => {
    const quiz = addQuiz({ title: res.title || `Quiz · ${name}`, subjectId: sid, source: path, questions: res.questions });
    clear(body).append(h('div', { class: 'gen-wait' }, ico('check', 30, 'ok'),
      h('p', null, h('strong', null, quiz.title)), h('p', { class: 'muted' }, `${quiz.questions.length} perguntas salvas em Quizzes.`)));
    clear(footer).append(h('button', { class: 'btn', onClick: () => m.close() }, 'Mais tarde'),
      h('button', { class: 'btn primary', onClick: () => { m.close(); openView('quiz-run', { id: quiz.id }); } }, 'Começar quiz'));
  };

  form();
}
