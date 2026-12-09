/* Anonimal staff console — console bundle (served only to authenticated sessions) */
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);

  const API_BASE = String(window.ANONIMAL_API || '').replace(/\/+$/, '');
  let token = sessionStorage.getItem('anonimal_token') || '';

  const api = (path, options = {}) => {
    const headers = new Headers(options.headers || {});
    if (token) headers.set('Authorization', 'Bearer ' + token);
    return fetch(API_BASE + path, { ...options, headers, credentials: 'omit' });
  };

  const setToken = (value) => {
    token = value || '';
    if (token) sessionStorage.setItem('anonimal_token', token);
    else sessionStorage.removeItem('anonimal_token');
  };

  const ui = {
    body: document.body,
    logout: $('logout'),
    sessionUser: $('session-user'),
    uploadForm: $('upload-form'),
    title: $('title'),
    version: $('version'),
    cat: $('cat'),
    description: $('description'),
    file: $('file'),
    drop: $('drop'),
    dropName: $('drop-name'),
    dropSub: $('drop-sub'),
    publishBtn: $('publish-btn'),
    progress: $('progress'),
    progressBar: $('progress-bar'),
    list: $('release-list'),
    count: $('release-count'),
    navCount: $('nav-count'),
    search: $('release-search'),
    refresh: $('refresh'),
    statTotal: $('stat-total'),
    statSize: $('stat-size'),
    statCats: $('stat-cats'),
    statLatest: $('stat-latest'),
    toast: $('toast'),
    toastText: $('toast-text'),
  };

  const state = { releases: [], query: '', uploading: false, editingId: null };

  /* ---------- helpers ---------- */

  const make = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  };

  const legacyCopy = (text) => {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.top = '-1000px';
    area.style.opacity = '0';
    document.body.append(area);
    area.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    area.remove();
    return ok;
  };

  const copyText = async (text, button, original) => {
    if (!text) return;
    let ok = false;
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch {
      ok = legacyCopy(text);
    }
    if (ok) {
      button.textContent = 'copied';
      setTimeout(() => { button.textContent = original; }, 1100);
      toast('SHA-256 copied to clipboard');
    } else {
      toast('Copy failed — select the hash manually', 'err');
    }
  };

  const fmtBytes = (n) => {
    if (!Number.isFinite(n) || n <= 0) return '0 B';
    if (n < 1024) return n + ' B';
    const units = ['KB', 'MB', 'GB', 'TB'];
    let v = n;
    let i = -1;
    do { v /= 1024; i++; } while (v >= 1024 && i < units.length - 1);
    return (v >= 100 ? v.toFixed(0) : v.toFixed(1)) + ' ' + units[i];
  };

  const fmtDate = (iso) => {
    const d = new Date(iso);
    return Number.isNaN(d.getTime())
      ? '—'
      : d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  };

  let toastTimer = null;
  const toast = (message, kind) => {
    ui.toastText.textContent = message;
    ui.toast.classList.toggle('err', kind === 'err');
    ui.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => ui.toast.classList.remove('show'), 2600);
  };

  const setAuthed = (authed, user) => {
    ui.body.classList.toggle('authed', authed);
    ui.loginView.hidden = authed;
    ui.appView.hidden = !authed;
    if (authed) {
      ui.key.value = '';
      ui.sessionUser.textContent = user || 'session active';
      ui.sessionUser.title = user || '';
      refresh();
    } else {
      state.releases = [];
      state.query = '';
      ui.search.value = '';
      render();
    }
  };

  /* ---------- render ---------- */

  const matches = (r) => {
    const q = state.query.trim().toLowerCase();
    if (!q) return true;
    return [r.title, r.version, r.category, r.description, r.sha256]
      .filter(Boolean)
      .join(' ')
      .toLowerCase()
      .includes(q);
  };

  const buildRow = (r) => {
    const row = make('div', 'row');
    row.setAttribute('role', 'row');

    const main = make('div', 'c-main');
    main.setAttribute('role', 'cell');
    const title = make('div', 'r-title', r.title || 'untitled');
    title.title = r.title || 'untitled';
    const meta = make('div', 'r-meta');
    if (r.version) {
      meta.append(make('span', null, 'v' + r.version));
      meta.append(make('span', 'sep', '·'));
    }
    meta.append(make('span', null, fmtBytes(r.size)));
    meta.append(make('span', 'sep', '·'));
    meta.append(make('span', null, fmtDate(r.date)));
    main.append(title, meta);

    const cat = make('div', 'c-cat');
    cat.setAttribute('role', 'cell');
    cat.append(make('span', 'chip', r.category || 'other'));

    const hashCell = make('div', 'c-hash');
    hashCell.setAttribute('role', 'cell');

    const hash = make('button', 'hash', r.sha256 || '—');
    hash.type = 'button';
    hash.title = 'Copy SHA-256 · ' + (r.sha256 || '');
    hash.addEventListener('click', () => copyText(r.sha256 || '', hash, r.sha256 || ''));
    hashCell.append(hash);

    const actions = make('div', 'actions');
    actions.setAttribute('role', 'cell');

    const edit = make('button', 'icon-btn');
    edit.type = 'button';
    edit.title = 'Edit release';
    edit.setAttribute('aria-label', 'Edit ' + (r.title || 'release'));
    edit.innerHTML = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';
    edit.addEventListener('click', () => startEdit(r));
    actions.append(edit);

    const del = make('button', 'icon-btn danger');
    del.type = 'button';
    del.title = 'Delete release';
    del.setAttribute('aria-label', 'Delete ' + (r.title || 'release'));
    del.innerHTML = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M6 7l1 13h10l1-13"/><path d="M9 7V4h6v3"/></svg>';
    del.addEventListener('click', () => removeRelease(r));
    actions.append(del);

    row.append(main, cat, hashCell, actions);
    return row;
  };

  const startEdit = (release) => {
    state.editingId = release.id;

    ui.title.value = release.title || '';
    ui.version.value = release.version || '';
    ui.cat.value = release.category || 'other';
    ui.description.value = release.description || '';
    const nameInput = $('download-name');
    if (nameInput) nameInput.value = release.downloadName || '';
    if (ui.file) ui.file.required = false;

    ui.publishBtn.textContent = 'Save changes';
    const cancel = $('cancel-edit');
    if (cancel) cancel.hidden = false;

    ui.uploadForm.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  const stopEdit = () => {
    state.editingId = null;
    ui.uploadForm.reset();
    setDropLabel();
    if (ui.file) ui.file.required = true;
    ui.publishBtn.textContent = 'Publish release';
    const cancel = $('cancel-edit');
    if (cancel) cancel.hidden = true;
  };

  const saveEdit = async (file, meta, logoFile) => {
    setUploading(true);
    setProgress(0.001);

    const fd = new FormData();
    Object.entries(meta).forEach(([key, value]) => fd.append(key, value));
    fd.append('logoFile', logoFile);
    if (file) fd.append('file', file);

    const xhr = new XMLHttpRequest();
    xhr.open('PATCH', API_BASE + '/api/releases/' + encodeURIComponent(state.editingId));
    if (token) xhr.setRequestHeader('Authorization', 'Bearer ' + token);
    xhr.responseType = 'text';

    xhr.upload.addEventListener('progress', (e) => {
      if (e.lengthComputable) setProgress(e.loaded / e.total);
    });

    xhr.addEventListener('load', () => {
      setProgress(0);
      setUploading(false);

      if (xhr.status >= 200 && xhr.status < 300) {
        toast('Release updated');
        stopEdit();
        refresh();
        return;
      }

      let message = 'Update failed';
      try {
        const body = JSON.parse(xhr.responseText);
        if (body && body.error) message = body.error;
      } catch { /* ignore */ }
      toast(message, 'err');
    });

    xhr.addEventListener('error', () => {
      setProgress(0);
      setUploading(false);
      toast('Update failed — server unreachable', 'err');
    });

    xhr.send(fd);
  };

  const render = () => {
    const list = state.releases.filter(matches);

    ui.list.textContent = '';

    if (!state.releases.length) {
      const empty = make('div', 'empty');
      empty.innerHTML =
        '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8l9-5 9 5v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1Z"/><path d="M3 8h18"/><path d="M12 3v18"/></svg>';
      empty.append(make('strong', null, 'No releases yet'));
      empty.append(make('span', null, 'Upload the first build to populate the index.'));
      ui.list.append(empty);
    } else if (!list.length) {
      const empty = make('div', 'empty');
      empty.append(make('strong', null, 'Nothing matches'));
      empty.append(make('span', null, 'Try a different search term.'));
      ui.list.append(empty);
    } else {
      const frag = document.createDocumentFragment();
      for (const r of list) frag.append(buildRow(r));
      ui.list.append(frag);
    }

    const total = state.releases.length;
    const size = state.releases.reduce((sum, r) => sum + (Number(r.size) || 0), 0);
    const cats = new Set(state.releases.map((r) => r.category || 'other'));
    const latest = state.releases
      .map((r) => new Date(r.date))
      .filter((d) => !Number.isNaN(d.getTime()))
      .sort((a, b) => b - a)[0];

    ui.count.textContent = String(total);
    ui.navCount.textContent = String(total);
    ui.statTotal.textContent = String(total);
    ui.statSize.textContent = fmtBytes(size);
    ui.statCats.textContent = String(cats.size);
    ui.statLatest.textContent = latest
      ? latest.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
      : '—';
  };

  const signOut = () => {
    setToken('');
    location.reload();
  };

  /* ---------- data ---------- */

  const refresh = async () => {
    ui.refresh.disabled = true;
    try {
      const res = await api('/api/releases', { headers: { Accept: 'application/json' } });
      if (res.status === 401) {
        signOut();
        return;
      }
      if (!res.ok) throw new Error('http ' + res.status);
      const data = await res.json();
      state.releases = Array.isArray(data) ? data : [];
      render();
    } catch {
      state.releases = [];
      render();
      toast('Could not load releases', 'err');
    } finally {
      ui.refresh.disabled = false;
    }
  };

  const removeRelease = async (r) => {
    if (!confirm('Delete "' + (r.title || 'release') + '"?\nThis removes the file from disk.')) return;
    try {
      const res = await api('/api/releases/' + encodeURIComponent(r.id), { method: 'DELETE' });
      if (!res.ok) throw new Error('http ' + res.status);
      state.releases = state.releases.filter((x) => x.id !== r.id);
      render();
      toast('Release deleted');
    } catch {
      toast('Delete failed', 'err');
    }
  };

  /* ---------- upload ---------- */

  const setDropLabel = () => {
    const file = ui.file.files && ui.file.files[0];
    if (file) {
      ui.drop.classList.add('has-file');
      ui.dropName.textContent = file.name;
      ui.dropSub.textContent = fmtBytes(file.size) + ' · ready to publish';
    } else {
      ui.drop.classList.remove('has-file');
      ui.dropName.textContent = 'Drop a build here or click to browse';
      ui.dropSub.textContent = 'Any file type · up to 10 GB';
    }
  };

  const setProgress = (ratio) => {
    ui.progress.classList.toggle('on', ratio > 0 && ratio < 1);
    ui.progressBar.style.width = Math.max(0, Math.min(1, ratio)) * 100 + '%';
  };

  const setUploading = (busy) => {
    state.uploading = busy;
    ui.publishBtn.disabled = busy;
    ui.publishBtn.textContent = busy ? 'Publishing…' : 'Publish release';
    for (const el of [ui.title, ui.version, ui.cat, ui.description, ui.file]) el.disabled = busy;
  };

  const sendLogo = async () => {
    const input = $('logo-file');
    const file = input && input.files && input.files[0];
    if (!file) return '';

    const fd = new FormData();
    fd.append('logo', file);

    const res = await fetch(API_BASE + '/api/logo', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token },
      body: fd,
    });

    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || 'logo upload failed');
    }

    const data = await res.json();
    return data.file || '';
  };

  const uploadChunked = async (file, meta) => {
    const headers = { Authorization: 'Bearer ' + token };
    setUploading(true);
    setProgress(0.001);

    try {
      const initRes = await fetch(API_BASE + '/api/upload/init', {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: file.name, size: file.size }),
      });
      if (!initRes.ok) throw new Error((await initRes.json().catch(() => ({}))).error || 'upload init failed');
      const { id } = await initRes.json();

      const CHUNK = 8 * 1024 * 1024;
      let offset = 0;
      while (offset < file.size) {
        const blob = file.slice(offset, Math.min(offset + CHUNK, file.size));
        const res = await fetch(API_BASE + '/api/upload/chunk/' + id, {
          method: 'PUT',
          headers: { ...headers, 'Content-Type': 'application/octet-stream' },
          body: blob,
        });
        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'chunk failed');
        offset += blob.size;
        setProgress(offset / file.size);
      }

      const done = await fetch(API_BASE + '/api/upload/complete/' + id, {
        method: 'PUT',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify(meta),
      });
      if (!done.ok) throw new Error((await done.json().catch(() => ({}))).error || 'finalise failed');

      ui.uploadForm.reset();
      setDropLabel();
      toast('Release published');
      refresh();
    } catch (error) {
      toast(error.message || 'Upload failed', 'err');
    } finally {
      setProgress(0);
      setUploading(false);
    }
  };

  const upload = async (event) => {
    event.preventDefault();
    if (state.uploading) return;

    const file = ui.file.files && ui.file.files[0];
    const title = ui.title.value.trim();

    if (!title) {
      toast('Title is required', 'err');
      ui.title.focus();
      return;
    }
    if (!file && !state.editingId) {
      toast('Choose a file to upload', 'err');
      ui.drop.classList.add('drag');
      setTimeout(() => ui.drop.classList.remove('drag'), 600);
      return;
    }

    let logoFile = '';
    try {
      logoFile = await sendLogo();
    } catch (error) {
      toast(error.message || 'logo upload failed', 'err');
      return;
    }

    const meta = {
      title,
      version: ui.version.value.trim(),
      category: ui.cat.value,
      description: ui.description.value,
      downloadName: $('download-name') ? $('download-name').value.trim() : '',
    };

    if (state.editingId) {
      saveEdit(file, meta, logoFile);
      return;
    }

    // Anything over 80 MB goes in chunks: no single-request proxy limit.
    if (file.size > 80 * 1024 * 1024) {
      uploadChunked(file, {
        title,
        version: ui.version.value.trim(),
        category: ui.cat.value,
        description: ui.description.value,
        downloadName: $('download-name') ? $('download-name').value.trim() : '',
        logoFile,
      });
      return;
    }

    const fd = new FormData();
    fd.append('title', title);
    fd.append('version', ui.version.value.trim());
    fd.append('category', ui.cat.value);
    fd.append('description', ui.description.value);
    fd.append('downloadName', $('download-name') ? $('download-name').value.trim() : '');
    fd.append('logoFile', logoFile);
    fd.append('file', file);

    const xhr = new XMLHttpRequest();
    xhr.open('POST', API_BASE + '/api/upload');
    if (token) xhr.setRequestHeader('Authorization', 'Bearer ' + token);
    xhr.responseType = 'text';

    xhr.upload.addEventListener('progress', (e) => {
      if (e.lengthComputable) setProgress(e.loaded / e.total);
    });

    xhr.addEventListener('load', () => {
      setProgress(0);
      if (xhr.status >= 200 && xhr.status < 300) {
        ui.uploadForm.reset();
        setDropLabel();
        setUploading(false);
        toast('Release published');
        refresh();
        return;
      }
      setUploading(false);
      let message = 'Upload failed';
      try {
        const body = JSON.parse(xhr.responseText);
        if (body && body.error) message = body.error;
      } catch { /* keep default */ }
      toast(message, 'err');
    });

    xhr.addEventListener('error', () => {
      setProgress(0);
      setUploading(false);
      toast('Upload failed — server unreachable', 'err');
    });

    xhr.addEventListener('abort', () => {
      setProgress(0);
      setUploading(false);
      toast('Upload cancelled', 'err');
    });

    setUploading(true);
    setProgress(0.001);
    xhr.send(fd);
  };

  /* ---------- wiring ---------- */

  ui.file.addEventListener('change', setDropLabel);

  ['dragenter', 'dragover'].forEach((type) =>
    ui.drop.addEventListener(type, (e) => {
      e.preventDefault();
      ui.drop.classList.add('drag');
    })
  );

  ['dragleave', 'drop'].forEach((type) =>
    ui.drop.addEventListener(type, () => ui.drop.classList.remove('drag'))
  );

  ui.uploadForm.addEventListener('submit', upload);

  const cancelEditBtn = $('cancel-edit');
  if (cancelEditBtn) cancelEditBtn.addEventListener('click', stopEdit);

  ui.search.addEventListener('input', () => {
    state.query = ui.search.value;
    render();
  });

  ui.refresh.addEventListener('click', refresh);

  document.querySelectorAll('[data-nav]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('[data-nav]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      if (btn.dataset.nav === 'upload') {
        $('upload-form').scrollIntoView({ behavior: 'smooth', block: 'start' });
        setTimeout(() => ui.title.focus({ preventScroll: true }), 260);
      } else {
        $('releases').scrollIntoView({ behavior: 'smooth', block: 'start' });
        setTimeout(() => ui.search.focus({ preventScroll: true }), 260);
      }
    });
  });

  const logoutBtn = $('logout');
  if (logoutBtn) {
    logoutBtn.addEventListener('click', async () => {
      try {
        await api('/api/logout', { method: 'POST' });
      } catch { /* ignore */ }
      signOut();
    });
  }

  refresh();
})();
