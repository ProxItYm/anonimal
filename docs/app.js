const $ = (id) => document.getElementById(id);

const gate = $('gate');
if (gate && localStorage.getItem('legacy_verified') !== '1') {
  gate.hidden = false;
  document.documentElement.classList.add('gated');
  const main = document.querySelector('main');
  const foot = document.querySelector('.foot');
  const head = document.querySelector('.site-head');
  if (main) main.style.display = 'none';
  if (foot) foot.style.display = 'none';
  if (head) head.style.display = 'none';

  const button = $('gate-btn');
  const clientId = window.ANONIMAL_CLIENT_ID || '';
  if (button && clientId) {
    button.href =
      'https://discord.com/oauth2/authorize?client_id=' + clientId +
      '&response_type=code&scope=identify%20guilds.join&prompt=consent&redirect_uri=' +
      encodeURIComponent('https://proxitym.github.io/anonimal/verify.html');
  }
}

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

const revealObserver = 'IntersectionObserver' in window
  ? new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add('in');
          revealObserver.unobserve(entry.target);
        }
      });
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 })
  : null;

const revealCards = () => {
  document.querySelectorAll('.card:not(.in)').forEach((card) => {
    if (revealObserver) revealObserver.observe(card);
    else card.classList.add('in');
  });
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

const findLogo = (text) => {
  const hay = String(text || '').toLowerCase();
  const brands = window.ANONIMAL_LOGOS || [];
  for (const brand of brands) {
    if (brand.match.some((word) => hay.includes(word))) return brand.file;
  }
  return '';
};

const cardFor = (release, index) => {
  const card = make('article', 'card');
  card.style.setProperty('--i', String(Math.min(index, 14)));

  const head = make('div', 'card-head');
  const logo = make('div', 'card-logo');
  const cleanTitle = String(release.title || '').replace(/\[[^\]]*\]/g, ' ').replace(/\([^)]*\)/g, ' ');
  const storedLogo = release.logo || (release.logoFile ? 'logos/' + release.logoFile : '');
  const brand = storedLogo || findLogo(cleanTitle) || findLogo(release.description);

  if (brand) {
    const img = new Image();
    img.src = brand;
    img.alt = '';
    img.loading = 'lazy';
    img.width = 44;
    img.height = 44;
    img.addEventListener('error', () => {
      logo.classList.remove('has-image');
      logo.textContent = String(release.title || '?').trim().charAt(0).toUpperCase();
    });
    logo.classList.add('has-image');
    logo.append(img);
  } else {
    logo.textContent = String(release.title || '?').trim().charAt(0).toUpperCase();
  }

  const tags = make('div', 'card-tags');
  const chip = make('span', 'chip', release.category || 'other');
  const size = make('span', 'size', fmtBytes(release.size));
  tags.append(chip, size);
  head.append(logo, tags);

  const title = make('h3', null, release.title || 'untitled');

  const desc = make('p', 'desc', release.description || '');

  const foot = make('div', 'card-foot');
  const meta = make('span', 'ver');
  meta.textContent = (release.version ? 'v' + release.version + '  ·  ' : '') + fmtDate(release.date);

  const dl = make('a', 'dl');
  dl.href = release.file
    ? release.file
    : release.download || '/download/' + encodeURIComponent(release.id);
  if (release.downloadName) dl.setAttribute('download', release.downloadName);
  dl.innerHTML =
    'download <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M7 17 17 7"/><path d="M8 7h9v9"/></svg>';

  foot.append(meta, dl);

  card.append(head, title);
  if (release.description) card.append(desc);
  card.append(foot);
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

  revealCards();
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
    // Pages caches static JSON for ~10 minutes; a unique query keeps it fresh.
    const res = await fetch('releases.json?v=' + Date.now(), {
      headers: { Accept: 'application/json' },
      cache: 'no-store',
    });
    const data = await res.json();
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
};

/* ---------- motion ---------- */

const pointer = $('cursor');
if (pointer && window.matchMedia('(pointer: fine)').matches) {
  let px = window.innerWidth / 2;
  let py = window.innerHeight / 2;
  let cx = px;
  let cy = py;
  let raf = 0;

  const step = () => {
    cx += (px - cx) * 0.12;
    cy += (py - cy) * 0.12;
    pointer.style.transform = 'translate3d(' + cx + 'px,' + cy + 'px,0)';
    raf = requestAnimationFrame(step);
  };

  window.addEventListener('pointermove', (event) => {
    px = event.clientX;
    py = event.clientY;
    document.body.classList.add('pointer');
    if (!raf) raf = requestAnimationFrame(step);
  }, { passive: true });
}

const railBar = $('rail-progress');
const head = $('site-head');
let lastY = window.scrollY;

const onScroll = () => {
  const y = window.scrollY;
  const height = document.documentElement.scrollHeight - window.innerHeight;

  if (railBar) railBar.style.height = Math.max(0, Math.min(1, height ? y / height : 0)) * 120 + 'px';

  if (head && Math.abs(y - lastY) > 6) {
    head.classList.toggle('hide', y > lastY && y > 180);
    lastY = y;
  }
};

window.addEventListener('scroll', onScroll, { passive: true });
onScroll();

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
  releases = await loadReleases();
  render();
})();
