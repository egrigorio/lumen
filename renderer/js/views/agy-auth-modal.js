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
  return /AUTH_REQUIRED|conecte o antigravity|connect antigravity/i.test(String(err.message || ''));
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
    placeholder: 'AIza… or access code',
    autocomplete: 'off',
    spellcheck: false,
    'aria-label': 'API key or access code',
  });
  const toggleBtn = h('button', {
    type: 'button',
    class: 'icon-btn tiny agy-key-toggle',
    title: 'Show key',
    'aria-label': 'Show key',
    onClick: () => {
      revealed = !revealed;
      keyInput.type = revealed ? 'text' : 'password';
      toggleBtn.title = revealed ? 'Hide key' : 'Show key';
      toggleBtn.setAttribute('aria-label', revealed ? 'Hide key' : 'Show key');
      toggleBtn.classList.toggle('on', revealed);
    },
  }, ico('eye', 14));
  const keySubmitBtn = h('button', {
    type: 'button',
    class: 'btn agy-key-submit',
    disabled: true,
    onClick: () => submitApiKey(),
  }, 'Connect');
  const errorEl = h('p', { class: 'agy-auth-error', role: 'alert', hidden: true });

  const setError = (msg) => {
    errorEl.textContent = msg || '';
    errorEl.hidden = !msg;
  };

  const syncKeyBtn = () => {
    keySubmitBtn.disabled = keyBusy || oauthPending || !keyInput.value.trim();
    keySubmitBtn.textContent = keyBusy ? 'Connecting…' : 'Connect';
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
    toast('Antigravity connected!', { kind: 'success' });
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
      setError(err?.message || 'Could not complete Google sign-in.');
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
      setError(err?.message || 'Invalid or expired key. Check the code and try again.');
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
            h('strong', null, 'Waiting for confirmation in your browser…')),
          h('p', { class: 'muted small' }, 'Finish signing in using the window that opened in your browser.'),
          h('button', { type: 'button', class: 'btn small', onClick: () => cancelOAuth() }, 'Cancel')),
      );
      return;
    }
    oauthSlot.append(
      h('button', {
        type: 'button',
        class: 'btn primary large agy-oauth-btn',
        onClick: () => startOAuth('oauth-personal'),
      }, ico('sparkles', 15), 'Sign in with Google'),
      h('button', {
        type: 'button',
        class: 'btn ghost small agy-enterprise-btn',
        onClick: () => startOAuth('oauth-business'),
      }, 'Use work account (Gemini Enterprise)'),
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
        title: 'Close',
        'aria-label': 'Close',
        onClick: closeDialog,
      }, ico('x', 15))),
    h('h2', { id: 'agy-auth-title', class: 'agy-auth-title' }, 'Connect Antigravity'),
    h('p', { class: 'agy-auth-sub' }, 'Sign in with your Google account or paste an API key to use the assistant and generate summaries, flashcards, and quizzes.'),
    oauthSlot,
    h('div', { class: 'agy-auth-sep', role: 'separator' }, h('span', null, 'or paste your access code / API key')),
    h('div', { class: 'agy-key-group' },
      h('div', { class: 'agy-key-wrap' }, keyInput, toggleBtn),
      keySubmitBtn),
    errorEl,
    h('div', { class: 'agy-auth-foot' },
      h('span', null, 'Prefer the terminal? '),
      h('button', {
        type: 'button',
        class: 'link-btn',
        onClick: async () => {
          if (await copyText('agy')) toast('Command copied', { kind: 'success' });
          else toast('Could not copy.', { kind: 'error' });
        },
      }, 'Copy command ', h('code', null, 'agy'))));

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
