/* Anonimal staff console — sign-in shell.
   The console itself is fetched from the API only with a valid token. */
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const API_BASE = String(window.ANONIMAL_API || '').replace(/\/+$/, '');
  let token = sessionStorage.getItem('anonimal_token') || '';

  const setToken = (value) => {
    token = value || '';
    if (token) sessionStorage.setItem('anonimal_token', token);
    else sessionStorage.removeItem('anonimal_token');
  };

  const api = (path, options = {}) => {
    const headers = new Headers(options.headers || {});
    if (token) headers.set('Authorization', 'Bearer ' + token);
    return fetch(API_BASE + path, { ...options, headers, credentials: 'omit' });
  };

  const ui = {
    loginView: $('login-view'),
    loginForm: $('login-form'),
    loginBtn: $('login-btn'),
    loginError: $('login-error'),
    key: $('key'),
    passphrase: $('passphrase'),
    passphraseField: $('passphrase-field'),
    root: $('console-root'),
  };

  let loading = false;

  const fail = (message) => {
    ui.loginError.hidden = false;
    ui.loginError.textContent = message;
  };

  const loadConsole = async (user) => {
    if (loading) return;
    loading = true;

    try {
      const headers = { Authorization: 'Bearer ' + token };
      const [viewRes, jsRes] = await Promise.all([
        fetch(API_BASE + '/console/view.html', { headers }),
        fetch(API_BASE + '/console/app.js', { headers }),
      ]);

      if (!viewRes.ok || !jsRes.ok) throw new Error('console ' + viewRes.status);

      const [view, code] = await Promise.all([viewRes.text(), jsRes.text()]);

      ui.root.innerHTML = view;
      ui.root.hidden = false;
      ui.loginView.hidden = true;
      document.body.classList.add('authed');

      const userEl = $('session-user');
      if (userEl) {
        userEl.textContent = user || 'session';
        userEl.title = user || '';
      }

      const blob = new Blob([code], { type: 'text/javascript' });
      const script = document.createElement('script');
      script.src = URL.createObjectURL(blob);
      script.addEventListener('load', () => URL.revokeObjectURL(script.src));
      document.body.append(script);
    } catch {
      setToken('');
      ui.root.hidden = true;
      ui.root.textContent = '';
      document.body.classList.remove('authed');
      ui.loginView.hidden = false;
      fail('Could not load the console. Sign in again.');
    } finally {
      loading = false;
    }
  };

  const loadPanelConfig = async () => {
    try {
      const res = await api('/api/panel-config', { headers: { Accept: 'application/json' } });
      const data = await res.json();
      ui.passphraseField.hidden = !data.passphraseRequired;
    } catch {
      ui.passphraseField.hidden = true;
    }
  };

  ui.loginForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (ui.loginBtn.disabled) return;

    ui.loginError.hidden = true;
    ui.loginBtn.disabled = true;
    ui.loginBtn.textContent = 'Signing in…';

    try {
      const res = await api('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          key: ui.key.value.trim(),
          passphrase: ui.passphrase.value,
        }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        fail(data.error || 'Invalid or already used key.');
        ui.key.select();
        return;
      }

      const data = await res.json().catch(() => ({}));
      if (!data.token) {
        fail('Sign-in failed. Try a new key.');
        return;
      }

      setToken(data.token);

      if (ui.passphrase) ui.passphrase.value = '';
      if (ui.key) ui.key.value = '';

      await loadConsole(data.user);
    } catch {
      fail('Server unreachable. Try again.');
    } finally {
      ui.loginBtn.disabled = false;
      ui.loginBtn.textContent = 'Unlock console';
    }
  });

  ui.key.addEventListener('input', () => {
    const caret = ui.key.selectionStart;
    ui.key.value = ui.key.value.toUpperCase();
    if (caret != null) ui.key.setSelectionRange(caret, caret);
    ui.loginError.hidden = true;
  });

  (async () => {
    await loadPanelConfig();

    if (!token) return;

    try {
      const res = await api('/api/session', { headers: { Accept: 'application/json' } });
      const data = await res.json();
      if (data.admin) await loadConsole(data.user);
      else setToken('');
    } catch {
      setToken('');
    }
  })();
})();
