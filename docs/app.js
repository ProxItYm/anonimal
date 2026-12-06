const $ = (id) => document.getElementById(id);

const grid = $('grid');
const empty = $('empty');
const search = $('search');
const category = $('category');
const updatedEl = $('updated');
const statCount = $('stat-count');
const statSize = $('stat-size');
const shownEl = $('shown');
const emptyTitle = $('empty-title');
const emptySub = $('empty-sub');
const toastEl = $('toast');
const toastText = $('toast-text');

let releases = [];
let toastTimer = null;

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

const toast = (message) => {
  toastText.textContent = message;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2200);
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

const copyHash = async (text, label) => {
  let ok = false;
  try {
    await navigator.clipboard.writeText(text);
    ok = true;
  } catch {
    ok = legacyCopy(text);
  }
  if (!ok) return toast('Copy failed — select the hash manually');
  const original = label.textContent;
  label.textContent = 'copied to clipboard';
  setTimeout(() => { label.textContent = original; }, 1100);
  toast('SHA-256 copied');
};

const make = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
};

const cardFor = (release, index) => {
  const card = make('article', 'card');
  card.style.setProperty('--i', String(Math.min(index, 14)));

  const top = make('div', 'card-top');
  const chip = make('span', 'chip', release.category || 'other');
  const size = make('span', 'size', fmtBytes(release.size));
  top.append(chip, size);

  const title = make('h3', null, release.title || 'untitled');

  const desc = make('p', 'desc', release.description || '');

  const hash = make('button', 'hash', 'sha256 ' + (release.sha256 || ''));
  hash.type = 'button';
  hash.title = 'Copy SHA-256 · ' + (release.sha256 || '');
  hash.addEventListener('click', () => copyHash(release.sha256 || '', hash));

  const foot = make('div', 'card-foot');
  const meta = make('span', 'ver');
  meta.textContent = (release.version ? 'v' + release.version + '  ·  ' : '') + fmtDate(release.date);

  const dl = make('a', 'dl');
  dl.href = release.file ? release.file : '/download/' + encodeURIComponent(release.id);
  dl.innerHTML =
    'download <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M7 17 17 7"/><path d="M8 7h9v9"/></svg>';

  foot.append(meta, dl);

  card.append(top, title);
  if (release.description) card.append(desc);
  card.append(hash, foot);
  return card;
};

const render = () => {
  const q = search.value.trim().toLowerCase();
  const cat = category.value;

  const list = releases.filter((r) => {
    const hay = [r.title, r.version, r.description, r.category, r.sha256].filter(Boolean).join(' ').toLowerCase();
    return (!q || hay.includes(q)) && (!cat || r.category === cat);
  });

  grid.textContent = '';
  for (let i = 0; i < list.length; i++) grid.append(cardFor(list[i], i));

  const hasAny = releases.length > 0;
  empty.hidden = list.length > 0;
  emptyTitle.textContent = hasAny ? 'No matches' : 'Nothing here yet';
  emptySub.textContent = hasAny
    ? 'Try a different search or category.'
    : 'Uploads show up the moment they land.';

  const totalSize = releases.reduce((sum, r) => sum + (Number(r.size) || 0), 0);
  const latest = releases
    .map((r) => new Date(r.date))
    .filter((d) => !Number.isNaN(d.getTime()))
    .sort((a, b) => b - a)[0];

  statCount.textContent = String(releases.length);
  statSize.textContent = fmtBytes(totalSize);
  updatedEl.textContent = latest
    ? latest.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
    : '—';
  shownEl.textContent = hasAny ? list.length + ' of ' + releases.length : '';
};

let debounce = null;
search.addEventListener('input', () => {
  clearTimeout(debounce);
  debounce = setTimeout(render, 90);
});

category.addEventListener('change', render);

document.addEventListener('keydown', (event) => {
  if (event.key === '/' && document.activeElement !== search) {
    event.preventDefault();
    search.focus();
    search.select();
  }
  if (event.key === 'Escape' && document.activeElement === search) {
    search.value = '';
    search.blur();
    render();
  }
});

// GitHub Pages has no backend: read the snapshot built by tools/build-static.js.
const STATIC_HOST =
  location.protocol === 'file:' ||
  /(^|\.)github\.io$/i.test(location.hostname);

const readStatic = async () => {
  try {
    const res = await fetch('releases.json', { headers: { Accept: 'application/json' } });
    const data = await res.json();
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
};

const loadReleases = async () => {
  if (STATIC_HOST) return readStatic();

  try {
    const res = await fetch('/api/releases', { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error('api ' + res.status);
    const data = await res.json();
    if (Array.isArray(data)) return data;
    throw new Error('bad payload');
  } catch {
    return readStatic();
  }
};

(async () => {
  if (STATIC_HOST) {
    const panelOrigin = String(window.ANONIMAL_PANEL || '').replace(/\/+$/, '');
    document.querySelectorAll('a[href="admin.html"]').forEach((link) => {
      if (panelOrigin) link.href = panelOrigin + '/admin.html';
      else link.remove();
    });
  }

  releases = await loadReleases();
  render();
})();
