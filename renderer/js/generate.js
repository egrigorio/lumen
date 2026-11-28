// Diálogo "Gerar resumo / flashcards / quiz" e "Perguntar ao agy" (pedido livre sobre o material): gera com o Antigravity CLI (agy) deste Mac e, como alternativa,
// monta um prompt para colar no agente de IA do usuário (que cria um conjunto JSON importado automaticamente).
import { h, clear, ico, modal, toast, uid, baseName, isModKey, fmtShortcut } from './dom.js';
import { state, subjectOf, subject, addCards, addQuiz, updateSettings } from './state.js';
import { openView, openFile } from './router.js';
import { renderMarkdown } from './md.js';
import { generatePrompt, copyText, summaryNotePath, askNotePath } from './agent-prompts.js';
import { openAgyAuthModal, isAuthRequiredError } from './views/agy-auth-modal.js';

const api = window.lumen;

export function openGenerate({ path, kind = 'cards' }) {
  const sid = subjectOf(path) || '_';
  const name = baseName(path);
  const providerLabel = state.ai.provider === 'opencode' ? 'OpenCode' : state.ai.provider === 'claude' ? 'Claude' : 'Antigravity';
  const body = h('div', { class: 'gen' });
  const footer = h('div', { class: 'row end' });
  let jobId = null;
  const m = modal({
    title: { cards: 'Gerar flashcards', quiz: 'Gerar quiz', summary: 'Gerar resumo', ask: `Perguntar ao ${providerLabel}` }[kind],
    width: kind === 'summary' || kind === 'ask' ? 680 : 560,
    body,
    footer,
    onClose: () => { if (jobId) api.ai.cancel(jobId); },
  });

  const isSummary = kind === 'summary';
  const isAsk = kind === 'ask';
  const textual = isSummary || isAsk;
  const ask = h('textarea', { class: 'textarea', rows: 5, placeholder: 'Ex.: "explique o slow start com um exemplo numérico", "faça uma tabela comparando TCP e UDP", "quais perguntas de prova podem cair sobre isto?"', 'aria-label': 'O que você quer pedir' });
  const count = h('select', { class: 'select' }, (kind === 'cards' ? [8, 12, 20, 30] : [5, 10, 15, 20]).map((n) =>
    h('option', { value: n, selected: n === (kind === 'cards' ? 12 : 10) }, `${n} ${kind === 'cards' ? 'cartões' : 'perguntas'}`)));
  const language = h('select', { class: 'select' },
    h('option', { value: '' }, 'Idioma do material'), h('option', { value: 'português' }, 'Português'), h('option', { value: 'inglês' }, 'Inglês'));
  const focus = h('input', { class: 'input', placeholder: 'Opcional — ex.: "capítulo 3", "configurações", "perguntas de prova"' });
  const remember = h('input', { type: 'checkbox' });

  const promptBox = h('textarea', { class: 'textarea prompt-box', rows: 9, readOnly: true, 'aria-label': 'Prompt para o agente' });
  const currentPrompt = () => generatePrompt({ kind, path, count: Number(count.value), focus: focus.value.trim(), language: language.value, vaultPath: state.data.settings.vaultPath, ask: ask.value.trim() });
  const refreshPrompt = () => { promptBox.value = currentPrompt(); };
  for (const el of [count, language]) el.addEventListener('change', refreshPrompt);
  focus.addEventListener('input', refreshPrompt);
  ask.addEventListener('input', refreshPrompt);
  // ⌘↩ / Ctrl+Enter no campo do pedido envia ao CLI.
  ask.addEventListener('keydown', (e) => { if (e.key === 'Enter' && isModKey(e) && state.ai.available) { e.preventDefault(); confirmDirect(); } });

  const form = () => {
    refreshPrompt();
    clear(body).append(
      h('div', { class: 'gen-source' }, ico('file-text', 16), h('div', null, h('strong', null, name), h('div', { class: 'muted small' }, `${subject(sid).emoji} ${subject(sid).name}`))),
      ...(isAsk ? [h('label', { class: 'field' }, h('span', null, 'O que você quer fazer ou perguntar?'), ask)] : []),
      h('div', { class: 'row gap' },
        !textual && h('label', { class: 'field grow' }, h('span', null, 'Quantidade'), count),
        h('label', { class: 'field grow' }, h('span', null, 'Língua'), language)),
      ...(isAsk ? [] : [h('label', { class: 'field' }, h('span', null, 'Foco'), focus)]),
      h('p', { class: 'muted small' }, state.ai.available
        ? `O ${providerLabel} deste Mac lê o material e gera o resultado. Prefere usar outro agente? Copie o prompt abaixo.`
        : 'Nenhum agente de IA conectado: configure o Claude, o Antigravity ou o agente padrão (OpenCode) nas Configurações, ou copie o prompt abaixo.'),
      h('label', { class: 'field' }, h('span', null, 'Prompt para outro agente'), promptBox),
      h('p', { class: 'muted small' }, textual
        ? (isSummary ? 'O agente salva o resumo como nota na pasta lumen da cadeira. ' : '')
        : 'Cole no seu agente de IA (Claude Code, Claude Desktop, Cursor…). Quando ele terminar, o conjunto aparece aqui sozinho. ',
        h('a', { class: 'inline-link', onClick: () => { m.close(); openView('agent'); } }, 'Conectar um agente')),
    );
    const copy = async () => {
      if (await copyText(currentPrompt())) toast('Prompt copiado. Cole no seu agente.', { kind: 'success' });
      else { promptBox.focus(); promptBox.select(); toast(fmtShortcut('Não foi possível copiar; selecione o texto e use ⌘C.'), { kind: 'error' }); }
    };
    const hasCli = state.ai.available;
    clear(footer).append(
      h('button', { class: hasCli ? 'btn' : 'btn primary', autofocus: !hasCli, onClick: copy }, ico('copy', 13), 'Copiar prompt'),
      h('span', { class: 'spacer' }),
      h('button', { class: 'btn', onClick: () => m.close() }, 'Fechar'),
      hasCli ? h('button', { class: 'btn primary', autofocus: !isAsk, title: `Usa o ${providerLabel} deste Mac (⌘↩)`, onClick: confirmDirect }, ico('sparkles', 13), isAsk ? `Enviar ao ${providerLabel}` : `Gerar com ${providerLabel}`) : '');
    if (isAsk) requestAnimationFrame(() => ask.focus());
  };

  // A geração pelo CLI envia o conteúdo do arquivo ao provedor do modelo: pede confirmação na primeira vez.
  const confirmDirect = () => {
    if (isAsk && !ask.value.trim()) { ask.focus(); toast(`Escreva o que você quer pedir ao ${providerLabel}.`, { kind: 'error' }); return undefined; }
    if (state.data.settings.aiConsent) return run();
    clear(body).append(h('div', { class: 'notice' }, ico('info', 16),
      h('div', null,
        h('p', null, `O conteúdo deste arquivo será enviado ao provedor do modelo através do seu CLI local (${providerLabel}) para gerar o material. Evite arquivos com dados pessoais.`),
        h('label', { class: 'check' }, remember, 'Não avisar de novo'))));
    clear(footer).append(h('button', { class: 'btn', onClick: form }, 'Voltar'), h('button', { class: 'btn primary', onClick: run }, 'Continuar'));
    return undefined;
  };

  const run = async () => {
    if (remember.checked) updateSettings({ aiConsent: true });
    jobId = uid();
    clear(body).append(h('div', { class: 'gen-wait' }, h('div', { class: 'spinner' }),
      h('p', null, { cards: `O ${providerLabel} está lendo o material e escrevendo os cartões…`, quiz: `O ${providerLabel} está lendo o material e preparando o quiz…`, summary: `O ${providerLabel} está lendo o material e escrevendo o resumo…`, ask: `O ${providerLabel} está lendo o material e preparando a resposta…` }[kind]),
      h('p', { class: 'muted small' }, 'PDFs longos podem demorar um ou dois minutos.')));
    clear(footer).append(h('button', { class: 'btn', onClick: () => m.close() }, 'Cancelar'));
    try {
      const res = await api.ai.generate({ id: jobId, kind, path, count: Number(count.value), language: language.value, focus: focus.value.trim(), ask: ask.value.trim() });
      jobId = null;
      if (!m.el.isConnected) return;
      if (kind === 'cards') reviewCards(res.cards);
      else if (textual) summaryDone(res);
      else quizDone(res);
    } catch (err) {
      jobId = null;
      if (!m.el.isConnected) return;
      if (isAuthRequiredError(err) && state.ai.provider === 'agy') {
        const connect = () => openAgyAuthModal({ onSuccess: () => { if (m.el.isConnected) run(); } });
        clear(body).append(h('div', { class: 'notice' }, ico('lock', 16), h('div', null,
          h('strong', null, 'Conecte o Antigravity para continuar'),
          h('p', { class: 'muted small' }, 'Entre com sua conta Google ou insira uma chave de API para gerar o material.'))));
        clear(footer).append(
          h('button', { class: 'btn', onClick: () => m.close() }, 'Fechar'),
          h('button', { class: 'btn primary', onClick: connect }, 'Conectar Antigravity'));
        connect();
      } else {
        clear(body).append(h('div', { class: 'notice error' }, ico('alert', 16), h('p', null, err.message)));
        clear(footer).append(h('button', { class: 'btn', onClick: () => m.close() }, 'Fechar'), h('button', { class: 'btn primary', onClick: form }, 'Tentar de novo'));
      }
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

  const summaryDone = (res) => {
    const title = res.title || (isAsk ? `Resposta · ${name}` : `Resumo · ${name}`);
    const quote = ask.value.trim().split('\n').map((l) => `> ${l}`).join('\n');
    const text = isAsk
      ? `# ${title}\n\n> **Pedido ao agy** sobre [[${path}]]:\n>\n${quote}\n\n${res.markdown}\n`
      : `# ${title}\n\n> Resumo gerado com IA a partir de [[${path}]]. Confira com o material antes de confiar.\n\n${res.markdown}\n`;
    clear(body).append(h('div', { class: 'gen-summary md', html: renderMarkdown(text) }));
    const save = h('button', { class: 'btn primary', onClick: async () => {
      save.disabled = true;
      try {
        const target = await freePath(isAsk ? askNotePath(path, title) : summaryNotePath(path));
        await api.vault.writeNote(target, text);
        toast(isAsk ? 'Resposta salva como nota.' : 'Resumo salvo como nota.', { kind: 'success' });
        m.close();
        openFile(target);
      } catch (err) {
        save.disabled = false;
        toast(`Não foi possível salvar: ${err.message}`, { kind: 'error' });
      }
    } }, ico('check', 13), 'Salvar como nota');
    clear(footer).append(
      h('button', { class: 'btn', onClick: async () => { if (await copyText(isAsk ? res.markdown : text)) toast(isAsk ? 'Resposta copiada.' : 'Resumo copiado.', { kind: 'success' }); } }, ico('copy', 13), 'Copiar'),
      h('span', { class: 'spacer' }),
      isAsk ? h('button', { class: 'btn', onClick: form }, 'Pedir outra coisa') : '',
      h('button', { class: 'btn', onClick: () => m.close() }, isAsk ? 'Fechar' : 'Descartar'), save);
  };

  form();
}

// Não sobrescreve um resumo anterior: acrescenta " 2", " 3"… ao nome.
async function freePath(rel) {
  const base = rel.replace(/\.md$/, '');
  for (let i = 1; ; i++) {
    const candidate = i === 1 ? rel : `${base} ${i}.md`;
    const exists = await api.vault.stat(candidate).then((s) => Boolean(s), () => false);
    if (!exists) return candidate;
  }
}
