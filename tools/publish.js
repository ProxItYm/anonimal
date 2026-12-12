const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const LOG = path.join(ROOT, 'publish.log');
const LOCK = path.join(ROOT, '.publish.lock');

const log = (message) => {
  try {
    fs.appendFileSync(LOG, new Date().toISOString() + ' ' + message + '\n');
  } catch { /* ignore */ }
};

const sleep = (ms) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { /* spin */ }
};

const acquire = (deadline) => {
  while (Date.now() < deadline) {
    try {
      fs.writeFileSync(LOCK, String(process.pid), { flag: 'wx' });
      return true;
    } catch {
      try {
        const age = Date.now() - fs.statSync(LOCK).mtimeMs;
        if (age > 60_000) fs.unlinkSync(LOCK);
      } catch { /* ignore */ }
      sleep(500);
    }
  }
  return false;
};

if (!acquire(Date.now() + 30_000)) {
  log('skipped: another publish is running');
  process.exit(0);
}

try {
  // Push a changed bot.js to the host first — the site build is slower and the
  // two are independent.
  try {
    const { spawn } = require('child_process');
    spawn(process.execPath, [path.join(ROOT, 'tools', 'deploy-bot.js')], {
      cwd: ROOT,
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    }).unref();
  } catch { /* ignore */ }

  execFileSync(process.execPath, [path.join(ROOT, 'tools', 'build-static.js')], { cwd: ROOT, stdio: 'ignore' });
  execFileSync('git', ['add', 'docs'], { cwd: ROOT, stdio: 'ignore' });

  const changed = execFileSync('git', ['status', '--porcelain', 'docs'], { cwd: ROOT })
    .toString()
    .trim();

  if (!changed) {
    log('nothing to publish');
    process.exit(0);
  }

  execFileSync('git', ['commit', '-m', 'Publish releases', '--no-verify'], { cwd: ROOT, stdio: 'ignore' });
  execFileSync('git', ['push', 'origin', 'main'], { cwd: ROOT, stdio: 'ignore' });
  log('published');
} catch (error) {
  log('failed: ' + String(error.message || error).split('\n')[0]);
} finally {
  try { fs.unlinkSync(LOCK); } catch { /* ignore */ }
}
