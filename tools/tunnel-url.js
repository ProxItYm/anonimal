#!/usr/bin/env node
/*
 * Writes the current public panel origin (Cloudflare quick tunnel) into
 * panel-url.txt so the static build can link to it.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const LOG = path.join(os.tmpdir(), 'opencode', 'tunnel.err');
const OUT = path.join(__dirname, '..', 'panel-url.txt');

const readIf = (file) => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
};

const log = readIf(LOG) + readIf(LOG.replace(/\.err$/, '.out'));
if (!log) {
  console.log('no tunnel log found — keeping existing panel-url.txt');
  process.exit(0);
}

const matches = log.match(/https:\/\/[a-z0-9-]+\.(?:trycloudflare\.com|app\.lhr\.life)/g);
if (!matches || !matches.length) {
  console.log('no tunnel url in log — keeping existing panel-url.txt');
  process.exit(0);
}

const url = matches[matches.length - 1];
fs.writeFileSync(OUT, url + '\n');
console.log('panel origin: ' + url);
