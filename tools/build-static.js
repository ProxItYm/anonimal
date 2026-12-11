#!/usr/bin/env node
/*
 * Static build for GitHub Pages.
 * Copies the public site into docs/, snapshots releases.json and the uploads
 * it points at, and rewrites download links to static file paths.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const OUT_DIR = path.join(ROOT, 'docs');
const UPLOAD_DIR = path.join(ROOT, process.env.UPLOAD_DIR || 'uploads');
const DATA_FILE = path.join(ROOT, 'releases.json');

const entries = [
  'index.html',
  'style.css',
  'app.js',
  'logos.js',
  'robots.txt',
  'admin.html',
  'admin.css',
  'admin.js',
  'api.js',
  'autorefresh.js',
  'verify.html',
];

const copy = (from, to) => {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
};

fs.rmSync(OUT_DIR, { recursive: true, force: true });
fs.mkdirSync(path.join(OUT_DIR, 'assets'), { recursive: true });
fs.mkdirSync(path.join(OUT_DIR, 'files'), { recursive: true });

for (const file of entries) copy(path.join(PUBLIC_DIR, file), path.join(OUT_DIR, file));

// Resolve the public panel origin before rewriting the staff link.
let panelOrigin = '';
try {
  panelOrigin = fs.readFileSync(path.join(ROOT, 'panel-url.txt'), 'utf8').trim().replace(/\/+$/, '');
} catch {
  panelOrigin = '';
}

// Cache-bust assets and, when a panel origin exists, bake it into the HTML so
// the staff button works even if JavaScript is cached or disabled.
const stamp = Date.now().toString(36);
const indexPath = path.join(OUT_DIR, 'index.html');
let index = fs.readFileSync(indexPath, 'utf8');

index = index
  .replace(/href="style\.css"/g, 'href="style.css?v=' + stamp + '"')
  .replace(/src="logos\.js"/g, 'src="logos.js?v=' + stamp + '"')
  .replace(/src="app\.js"/g, 'src="app.js?v=' + stamp + '"')
  .replace(/src="autorefresh\.js"/g, 'src="autorefresh.js?v=' + stamp + '"');

fs.writeFileSync(indexPath, index);

// Cache-bust the console assets too.
const adminPath = path.join(OUT_DIR, 'admin.html');
if (fs.existsSync(adminPath)) {
  const admin = fs
    .readFileSync(adminPath, 'utf8')
    .replace(/href="admin\.css"/g, 'href="admin.css?v=' + stamp + '"')
    .replace(/src="api\.js"/g, 'src="api.js?v=' + stamp + '"')
    .replace(/src="admin\.js"/g, 'src="admin.js?v=' + stamp + '"');
  fs.writeFileSync(adminPath, admin);
}

// The staff console is a static page on this site; it talks to the panel API
// over HTTPS with a bearer token issued at sign-in.
let clientId = '';
try {
  const envText = fs.readFileSync(path.join(ROOT, 'discord-bot', '.env'), 'utf8');
  const match = /^CLIENT_ID=(\d+)/m.exec(envText);
  if (match) clientId = match[1];
} catch { /* ignore */ }

fs.writeFileSync(
  path.join(OUT_DIR, 'version.json'),
  JSON.stringify({ build: stamp, at: new Date().toISOString() }) + '\n',
);

const apiScript =
  'window.ANONIMAL_API = ' + JSON.stringify(panelOrigin) + ';\n' +
  'window.ANONIMAL_CLIENT_ID = ' + JSON.stringify(clientId) + ';\n';

fs.writeFileSync(path.join(OUT_DIR, 'api.js'), apiScript);

// api.js is fetched through GitHub Pages, which caches for 10 minutes — long
// enough for a tunnel restart to strand every visitor on a dead origin. Inline
// the values into the pages that need them so nothing can serve a stale copy.
const inline = '<script>' + apiScript.replace(/\n/g, ' ') + '</script>';

for (const page of ['index.html', 'verify.html']) {
  const pagePath = path.join(OUT_DIR, page);
  if (!fs.existsSync(pagePath)) continue;
  let html = fs.readFileSync(pagePath, 'utf8');
  html = html
    .replace(/<script src="api\.js"><\/script>/g, inline)
    .replace(/src="autorefresh\.js"/g, 'src="autorefresh.js?v=' + stamp + '"');
  fs.writeFileSync(pagePath, html);
}

const copyDir = (from, to) => {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    if (entry.isDirectory()) copyDir(source, target);
    else copy(source, target);
  }
};

const assetDir = path.join(PUBLIC_DIR, 'assets');
if (fs.existsSync(assetDir)) copyDir(assetDir, path.join(OUT_DIR, 'assets'));

let releases = [];
try {
  releases = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
} catch {
  releases = [];
}

// GitHub rejects files over 100 MB, so big releases stay on the panel host and
// their download links point back at it; small ones ship with the static site.
const MAX_STATIC_BYTES = 95 * 1024 * 1024;

const safeName = (name) =>
  String(name || 'download.bin')
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')
    .trim() || 'download.bin';

const usedNames = new Set();

const LOGO_DIR = path.join(UPLOAD_DIR, 'logos');
if (fs.existsSync(LOGO_DIR)) copyDir(LOGO_DIR, path.join(OUT_DIR, 'logos'));

const exported = releases.map((release) => {
  const { filename, ...rest } = release;
  const source = filename ? path.join(UPLOAD_DIR, filename) : null;
  const exists = source && fs.existsSync(source);
  const size = exists ? fs.statSync(source).size : 0;
  const fits = exists && size <= MAX_STATIC_BYTES;
  const logo = release.logoFile && fs.existsSync(path.join(LOGO_DIR, release.logoFile))
    ? 'logos/' + encodeURIComponent(release.logoFile)
    : release.logo || null;

  if (fits) {
    // Clean, human filename: no random prefix in the download dialog.
    let name = safeName(release.originalName || release.downloadName || filename);
    if (usedNames.has(name)) name = release.id.slice(0, 6) + '-' + name;
    usedNames.add(name);

    copy(source, path.join(OUT_DIR, 'files', name));
    return { ...rest, logo, file: 'files/' + encodeURIComponent(name), downloadName: name };
  }

  const remote = panelOrigin ? panelOrigin + '/download/' + release.id : null;
  return remote ? { ...rest, logo, download: remote } : { ...rest, logo };
});

fs.writeFileSync(path.join(OUT_DIR, 'releases.json'), JSON.stringify(exported, null, 2));
fs.writeFileSync(path.join(OUT_DIR, '.nojekyll'), '');



const missing = exported.filter((r) => !r.file).length;
console.log('static build: ' + exported.length + ' releases -> docs/' +
  (missing ? ' (' + missing + ' without files)' : ''));
