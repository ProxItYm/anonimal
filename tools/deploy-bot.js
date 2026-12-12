const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

/*
 * Uploads discord-bot/bot.js to the bot host and restarts it, but only when the
 * file actually changed. The API key and the last-deployed hash live in
 * %LOCALAPPDATA%\anonimal so nothing secret can end up in the repo.
 */

const ROOT = path.join(__dirname, '..');
const BOT_FILE = path.join(ROOT, 'discord-bot', 'bot.js');
const STATE_DIR = path.join(process.env.LOCALAPPDATA || os.homedir(), 'anonimal');
const KEY_FILE = path.join(STATE_DIR, 'bothosting.key');
const STATE_FILE = path.join(STATE_DIR, 'bot-upload.json');
const LOG = path.join(ROOT, 'publish.log');

const BASE = 'https://my.bothosting.dev/api/v1';
const DEPLOYMENT = process.env.BOTHOSTING_DEPLOYMENT || '513c2aa3';
const NAME = process.env.BOTHOSTING_NAME || 'my-bot';

const log = (message) => {
  try {
    fs.appendFileSync(LOG, new Date().toISOString() + ' bot: ' + message + '\n');
  } catch { /* ignore */ }
};

const readIf = (file) => {
  try {
    return fs.readFileSync(file, 'utf8').trim();
  } catch {
    return '';
  }
};

const main = async () => {
  const key = process.env.BOTHOSTING_KEY || readIf(KEY_FILE);
  if (!key) return log('skipped — no key at ' + KEY_FILE);

  const source = fs.readFileSync(BOT_FILE);
  const hash = crypto.createHash('sha256').update(source).digest('hex');
  if (readIf(STATE_FILE) && JSON.parse(readIf(STATE_FILE) || '{}').hash === hash) {
    return log('up to date');
  }

  const headers = { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' };
  const post = async (endpoint, body) => {
    const res = await fetch(BASE + '/deployments/' + DEPLOYMENT + endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60000),
    });
    return { ok: res.ok, status: res.status, text: (await res.text()).slice(0, 160) };
  };

  const upload = await post('/files/upload', {
    path: 'bot.js',
    base64: source.toString('base64'),
    confirm: NAME,
  });

  if (!upload.ok) return log('upload failed ' + upload.status + ' ' + upload.text);
  log('uploaded ' + source.length + ' bytes');

  const power = await post('/power', { signal: 'restart', confirm: NAME });
  if (!power.ok) {
    log('restart failed ' + power.status + ' ' + power.text);
    return;
  }

  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify({ hash, at: new Date().toISOString() }));
  } catch { /* ignore */ }

  log('deployed and restarted');
};

main().catch((error) => log('error: ' + String(error.message || error)));
