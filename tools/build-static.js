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

const entries = ['index.html', 'style.css', 'app.js', 'robots.txt'];

const copy = (from, to) => {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
};

fs.rmSync(OUT_DIR, { recursive: true, force: true });
fs.mkdirSync(path.join(OUT_DIR, 'assets'), { recursive: true });
fs.mkdirSync(path.join(OUT_DIR, 'files'), { recursive: true });

for (const file of entries) copy(path.join(PUBLIC_DIR, file), path.join(OUT_DIR, file));

const assetDir = path.join(PUBLIC_DIR, 'assets');
if (fs.existsSync(assetDir)) {
  for (const file of fs.readdirSync(assetDir)) {
    copy(path.join(assetDir, file), path.join(OUT_DIR, 'assets', file));
  }
}

let releases = [];
try {
  releases = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
} catch {
  releases = [];
}

const exported = releases.map((release) => {
  const { filename, ...rest } = release;
  const file = filename && fs.existsSync(path.join(UPLOAD_DIR, filename))
    ? 'files/' + filename
    : null;

  if (file) copy(path.join(UPLOAD_DIR, filename), path.join(OUT_DIR, file));

  return file ? { ...rest, file } : { ...rest };
});

fs.writeFileSync(path.join(OUT_DIR, 'releases.json'), JSON.stringify(exported, null, 2));
fs.writeFileSync(path.join(OUT_DIR, '.nojekyll'), '');

// Public staff-console origin for the static site. Empty = link hidden.
let panelOrigin = '';
try {
  panelOrigin = fs.readFileSync(path.join(ROOT, 'panel-url.txt'), 'utf8').trim().replace(/\/+$/, '');
} catch {
  panelOrigin = '';
}
fs.writeFileSync(
  path.join(OUT_DIR, 'panel.js'),
  'window.ANONIMAL_PANEL = ' + JSON.stringify(panelOrigin) + ';\n',
);

const missing = exported.filter((r) => !r.file).length;
console.log('static build: ' + exported.length + ' releases -> docs/' +
  (missing ? ' (' + missing + ' without files)' : ''));
