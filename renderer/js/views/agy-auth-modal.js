// Pop-up / Modal de autenticação amigável do Antigravity CLI (`agy`):
// - Login em 1 clique com conta Google (`oauth-personal`) ou corporativa (`oauth-business`).
// - Campo mascarado para colar chave de API / código (`gemini-api-key`) com validação inline.
// - Fallback discreto para copiar o comando `agy` no terminal.
import { h, clear, ico, toast } from '../dom.js';
import { refreshAiStatus } from '../state.js';
import { copyText } from '../agent-prompts.js';

const api = window.lumen;
let activeDialog = null;

export function isAuthRequiredError(err) {
  if (!err) return false;
  if (err.code === 'AUTH_REQUIRED') return true;
  return /AUTH_REQUIRED|conecte o antigravity/i.test(String(err.message || ''));
}

function attachLightDismiss(dialog, onDismiss) {
  let pressedOutside = false;
  const isOutside = (e) => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  dialog.addEventListener('pointerdown', (e) => {
    pressedOutside = e.target === dialog && isOutside(e);
  });
  dialog.addEventListener('click', (e) => {
    if (pressedOutside && e.target === dialog && isOutside(e)) onDismiss();
    pressedOutside = false;
  });
}

export function openAgyAuthModal({ focusKey = false, onSuccess = null, onCancel = null } = {}) {
  if (activeDialog && activeDialog.isConnected) {
    activeDialog.close();
  }

  let oauthPending = false;
  let keyBusy = false;
  let completed = false;
  let revealed = false;

  const dialog = h('dialog', {
    class: 'agy-auth-dialog',
    'aria-labelledby': 'agy-auth-title',
  });

  const oauthSlot = h('div', { class: 'agy-oauth-slot' });
  const keyInput = h('input', {
    type: 'password',
    class: 'input agy-key-input',
    placeholder: 'AIza… ou código de acesso',
    autocomplete: 'off',
    spellcheck: false,
    'aria-label': 'Chave de API ou código de acesso',
  });
  const toggleBtn = h('button', {
    type: 'button',
    class: 'icon-btn tiny agy-key-toggle',
    title: 'Mostrar chave',
    'aria-label': 'Mostrar chave',
    onClick: () => {
      revealed = !revealed;
      keyInput.type = revealed ? 'text' : 'password';
      toggleBtn.title = revealed ? 'Ocultar chave' : 'Mostrar chave';
      toggleBtn.setAttribute('aria-label', revealed ? 'Ocultar chave' : 'Mostrar chave');
      toggleBtn.classList.toggle('on', revealed);
    },
  }, ico('eye', 14));
  const keySubmitBtn = h('button', {
    type: 'button',
    class: 'btn agy-key-submit',
    disabled: true,
    onClick: () => submitApiKey(),
  }, 'Conectar');
  const errorEl = h('p', { class: 'agy-auth-error', role: 'alert', hidden: true });

  const setError = (msg) => {
    errorEl.textContent = msg || '';
    errorEl.hidden = !msg;
  };

  const syncKeyBtn = () => {
    keySubmitBtn.disabled = keyBusy || oauthPending || !keyInput.value.trim();
    keySubmitBtn.textContent = keyBusy ? 'Conectando…' : 'Conectar';
    keyInput.disabled = keyBusy || oauthPending;
  };

  keyInput.addEventListener('input', () => {
    if (!errorEl.hidden) setError('');
    syncKeyBtn();
  });
  keyInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !keySubmitBtn.disabled) {
      e.preventDefault();
      submitApiKey();
    }
  });

  const finishSuccess = async () => {
    completed = true;
    dialog.close();
    await refreshAiStatus().catch(() => {});
    toast('Antigravity conectado!', { kind: 'success' });
    onSuccess?.();
  };

  const cancelOAuth = async () => {
    if (!oauthPending) return;
    oauthPending = false;
    await api.agent.cancelAuth().catch(() => {});
    paintOAuth();
    syncKeyBtn();
  };

  const startOAuth = async (methodId) => {
    if (oauthPending || keyBusy) return;
    setError('');
    oauthPending = true;
    paintOAuth();
    syncKeyBtn();
    try {
      const res = await api.agent.authenticate({ methodId });
      if (!dialog.isConnected || res?.cancelled) {
        oauthPending = false;
        paintOAuth();
        syncKeyBtn();
        return;
      }
      await finishSuccess();
    } catch (err) {
      oauthPending = false;
      if (!dialog.isConnected) return;
      paintOAuth();
      syncKeyBtn();
      setError(err?.message || 'Não foi possível concluir o login com o Google.');
    }
  };

  const submitApiKey = async () => {
    const raw = keyInput.value.trim();
    if (!raw || keyBusy || oauthPending) return;
    setError('');
    keyBusy = true;
    syncKeyBtn();
    try {
      await api.agent.authenticate({ methodId: 'gemini-api-key', apiKey: raw });
      keyInput.value = '';
      if (!dialog.isConnected) return;
      await finishSuccess();
    } catch (err) {
      keyBusy = false;
      if (!dialog.isConnected) return;
      syncKeyBtn();
      setError(err?.message || 'Chave inválida ou expirada. Confira o código e tente novamente.');
      keyInput.focus();
      keyInput.select();
    }
  };

  const paintOAuth = () => {
    clear(oauthSlot);
    if (oauthPending) {
      oauthSlot.append(
        h('div', { class: 'agy-auth-waiting' },
          h('div', { class: 'agy-auth-waiting-row' },
            h('span', { class: 'spinner', 'aria-hidden': 'true' }),
            h('strong', null, 'Aguardando confirmação no navegador…')),
          h('p', { class: 'muted small' }, 'Conclua o login na janela que abriu no seu navegador.'),
          h('button', { type: 'button', class: 'btn small', onClick: () => cancelOAuth() }, 'Cancelar')),
      );
      return;
    }
    oauthSlot.append(
      h('button', {
        type: 'button',
        class: 'btn primary large agy-oauth-btn',
        onClick: () => startOAuth('oauth-personal'),
      }, ico('sparkles', 15), 'Entrar com Google'),
      h('button', {
        type: 'button',
        class: 'btn ghost small agy-enterprise-btn',
        onClick: () => startOAuth('oauth-business'),
      }, 'Usar conta corporativa (Gemini Enterprise)'),
    );
  };

  const closeDialog = () => {
    if (oauthPending) api.agent.cancelAuth().catch(() => {});
    dialog.close();
  };

  const body = h('div', { class: 'agy-auth-body' },
    h('div', { class: 'agy-auth-head' },
      h('span', { class: 'agy-auth-ico', 'aria-hidden': 'true' }, ico('sparkles', 20)),
      h('button', {
        type: 'button',
        class: 'icon-btn agy-auth-close',
        title: 'Fechar',
        'aria-label': 'Fechar',
        onClick: closeDialog,
      }, ico('x', 15))),
    h('h2', { id: 'agy-auth-title', class: 'agy-auth-title' }, 'Conectar o Antigravity'),
    h('p', { class: 'agy-auth-sub' }, 'Entre com sua conta Google ou cole uma chave de API para usar o assistente e gerar resumos, flashcards e quizzes.'),
    oauthSlot,
    h('div', { class: 'agy-auth-sep', role: 'separator' }, h('span', null, 'ou cole seu código / chave de API')),
    h('div', { class: 'agy-key-group' },
      h('div', { class: 'agy-key-wrap' }, keyInput, toggleBtn),
      keySubmitBtn),
    errorEl,
    h('div', { class: 'agy-auth-foot' },
      h('span', null, 'Prefere o terminal? '),
      h('button', {
        type: 'button',
        class: 'link-btn',
        onClick: async () => {
          if (await copyText('agy')) toast('Comando copiado', { kind: 'success' });
          else toast('Não foi possível copiar.', { kind: 'error' });
        },
      }, 'Copiar comando ', h('code', null, 'agy'))));

  dialog.append(body);
  paintOAuth();
  syncKeyBtn();

  attachLightDismiss(dialog, closeDialog);
  dialog.addEventListener('cancel', (e) => {
    e.preventDefault();
    closeDialog();
  });
  dialog.addEventListener('close', () => {
    if (oauthPending) {
      oauthPending = false;
      api.agent.cancelAuth().catch(() => {});
    }
    dialog.remove();
    if (activeDialog === dialog) activeDialog = null;
    if (!completed) onCancel?.();
  });

  document.body.append(dialog);
  activeDialog = dialog;
  dialog.showModal();
  if (focusKey) setTimeout(() => keyInput.focus(), 0);
  return { close: closeDialog };
}
