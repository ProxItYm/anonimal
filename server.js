const express = require('express');
const session = require('express-session');
const multer = require('multer');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const keys = require('./keys');

const readConfig = () => {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8'));
  } catch {
    return {};
  }
};

const FILE_CONFIG = readConfig();

const bool = (value, fallback) => {
  if (value === undefined || value === null || value === '') return fallback;
  return value === true || String(value).toLowerCase() === 'true';
};

const CONFIG = {
  port: Number(process.env.PORT) || FILE_CONFIG.port || 3000,
  botSecret: process.env.BOT_SECRET || FILE_CONFIG.botSecret || '',
  sessionSecret:
    process.env.SESSION_SECRET || FILE_CONFIG.sessionSecret || crypto.randomBytes(32).toString('hex'),
  keyTtlHours: Number(process.env.KEY_TTL_HOURS) || FILE_CONFIG.keyTtlHours || 24,
  uploadDir: process.env.UPLOAD_DIR || FILE_CONFIG.uploadDir || 'uploads',
  maxUploadBytes: Number(process.env.MAX_UPLOAD_BYTES) || FILE_CONFIG.maxUploadBytes || 10 * 1024 * 1024 * 1024,
  https: bool(process.env.HTTPS, FILE_CONFIG.https === true),
  trustProxy: bool(process.env.TRUST_PROXY, FILE_CONFIG.trustProxy === true),
  adminAllowlist: Array.isArray(FILE_CONFIG.adminAllowlist) ? FILE_CONFIG.adminAllowlist.map(String) : [],
  verifyGuildId: process.env.VERIFY_GUILD_ID || FILE_CONFIG.verifyGuildId || '',
  verifyRoleId: process.env.VERIFY_ROLE_ID || FILE_CONFIG.verifyRoleId || '',
  clientId: process.env.CLIENT_ID || FILE_CONFIG.clientId || '',
  clientSecret: process.env.CLIENT_SECRET || FILE_CONFIG.clientSecret || '',
};

const PANEL_PASSPHRASE = String(process.env.PANEL_PASSPHRASE || FILE_CONFIG.panelPassphrase || '');
const OWNER_DISCORD_ID = String(process.env.OWNER_ID || FILE_CONFIG.ownerDiscordId || '');

const CORS_ORIGINS = String(process.env.CORS_ORIGINS || 'https://proxitym.github.io')
  .split(',')
  .map((value) => value.trim())
  .filter(Boolean);

const UPLOAD_DIR = path.join(__dirname, CONFIG.uploadDir);
const PART_DIR = path.join(UPLOAD_DIR, '.parts');
const uploads = new Map();
const DATA_FILE = path.join(__dirname, 'releases.json');
const SECURITY_LOG = path.join(__dirname, 'security.log');
const BOT_SECRET = String(CONFIG.botSecret || '');
const TRUST_PROXY = CONFIG.trustProxy;
const HTTPS = CONFIG.https;
const ALLOWLIST = CONFIG.adminAllowlist;

fs.mkdirSync(UPLOAD_DIR, { recursive: true });
fs.mkdirSync(PART_DIR, { recursive: true });
for (const stale of fs.readdirSync(PART_DIR)) {
  try { fs.unlinkSync(path.join(PART_DIR, stale)); } catch {}
}
if (!fs.existsSync(DATA_FILE)) fs.writeFileSync(DATA_FILE, '[]');

const sanitize = (name) =>
  String(name).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 200);

const logSecurity = (event, req, extra) => {
  const line = JSON.stringify({
    at: new Date().toISOString(),
    event,
    ip: req.ip,
    method: req.method,
    path: req.originalUrl,
    ua: String(req.get('user-agent') || '').slice(0, 200),
    ...extra,
  });
  fs.appendFile(SECURITY_LOG, line + '\n', () => {});
};

/* ---------- rate limiting ---------- */

const buckets = new Map();

const hit = (bucket, ip, limit, windowMs) => {
  const now = Date.now();
  if (buckets.size > 20000) {
    for (const [key, entry] of buckets) if (entry.resetAt <= now) buckets.delete(key);
  }
  const id = bucket + ':' + ip;
  let entry = buckets.get(id);
  if (!entry || entry.resetAt <= now) {
    entry = { count: 0, resetAt: now + windowMs };
    buckets.set(id, entry);
  }
  entry.count += 1;
  return { allowed: entry.count <= limit, retryAfter: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)) };
};

const limitApi = (req, res, next) => {
  const { allowed, retryAfter } = hit('api', req.ip || 'unknown', 240, 60 * 1000);
  if (!allowed) {
    res.set('Retry-After', String(retryAfter));
    logSecurity('api_rate_limited', req);
    return res.status(429).json({ error: 'too many requests' });
  }
  next();
};

const limitLogin = (req, res, next) => {
  const ip = req.ip || 'unknown';
  const perIp = hit('login', ip, 20, 10 * 60 * 1000);
  const global = hit('login-global', 'all', 40, 10 * 60 * 1000);
  if (!perIp.allowed || !global.allowed) {
    res.set('Retry-After', String(perIp.retryAfter));
    logSecurity('login_rate_limited', req);
    return res.status(429).json({ error: 'too many attempts, try again later' });
  }
  next();
};

/* ---------- headers ---------- */

const CSP = [
  "default-src 'self'",
  "img-src 'self' data: https:",
  "style-src 'self'",
  "script-src 'self' blob:",
  "connect-src 'self'",
  "font-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

const securityHeaders = (req, res, next) => {
  res.set({
    'Content-Security-Policy': CSP,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()',
  });
  if (HTTPS) res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  if (req.path === '/admin.html' || req.path.startsWith('/api/')) {
    res.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
    res.set('Cache-Control', 'no-store');
  }
  next();
};

/* ---------- csrf ---------- */

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

const sameOrigin = (req) => {
  const origin = req.get('origin');
  const site = req.get('sec-fetch-site');

  if (site && site !== 'same-origin' && site !== 'same-site' && site !== 'none') return false;
  if (!origin) return true; // non-browser client; CSRF does not apply

  try {
    return new URL(origin).host === req.get('host');
  } catch {
    return false;
  }
};

const csrfGuard = (req, res, next) => {
  if (!MUTATING.has(req.method)) return next();
  if (req.path.startsWith('/api/bot/')) return next(); // shared secret, no cookies
  if (CORS_ORIGINS.includes(req.get('origin') || '')) return next(); // bearer-token clients
  if (sameOrigin(req)) return next();
  logSecurity('csrf_blocked', req, { origin: req.get('origin') || '' });
  res.status(403).json({ error: 'cross-origin request blocked' });
};

/* ---------- app ---------- */

fs.mkdirSync(path.join(UPLOAD_DIR, 'logos'), { recursive: true });

const logoStorage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, path.join(UPLOAD_DIR, 'logos')),
  filename: (req, file, cb) => {
    const ext = (path.extname(file.originalname) || '.png').toLowerCase().replace(/[^.a-z0-9]/g, '');
    cb(null, crypto.randomBytes(8).toString('hex') + ext.slice(0, 6));
  },
});

const logoUpload = multer({
  storage: logoStorage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => cb(null, String(file.mimetype || '').startsWith('image/')),
});

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOAD_DIR),
  filename: (req, file, cb) =>
    cb(null, crypto.randomBytes(6).toString('hex') + '_' + sanitize(file.originalname)),
});
const upload = multer({
  storage,
  limits: { fileSize: CONFIG.maxUploadBytes || 10 * 1024 * 1024 * 1024 },
});

let publishTimer = null;

const publishSite = () => {
  // Coalesce bursts (mass delete, quick uploads) into one build+push.
  if (publishTimer) clearTimeout(publishTimer);
  publishTimer = setTimeout(() => {
    publishTimer = null;
    try {
      const { spawn } = require('child_process');
      const child = spawn(process.execPath, [path.join(__dirname, 'tools', 'publish.js')], {
        cwd: __dirname,
        detached: true,
        stdio: 'ignore',
      });
      child.unref();
    } catch (error) {
      console.error('[publish] ' + error.message);
    }
  }, 4000);
};

const sha256File = (filePath) =>
  new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    fs.createReadStream(filePath)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')))
      .on('error', reject);
  });

const readReleases = () => JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
const writeReleases = (data) => fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2));
const publicRelease = ({ filename, ...rest }) => rest;

const app = express();
app.disable('x-powered-by');
if (TRUST_PROXY) app.set('trust proxy', 1);

app.use(securityHeaders);

app.use((req, res, next) => {
  const origin = req.get('origin');
  if (origin && CORS_ORIGINS.includes(origin)) {
    res.set({
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'content-type, authorization',
      'Access-Control-Max-Age': '600',
      Vary: 'Origin',
    });
    if (req.method === 'OPTIONS') return res.status(204).end();
  }
  next();
});

app.use(limitApi);
app.use(express.json({ limit: '256kb' }));
app.use(csrfGuard);
app.use(
  session({
    secret: CONFIG.sessionSecret,
    name: 'anon_sid',
    resave: false,
    saveUninitialized: false,
    rolling: true,
    cookie: {
      httpOnly: true,
      sameSite: 'strict',
      secure: HTTPS,
      maxAge: 1000 * 60 * 60 * 12,
    },
  })
);
app.use(express.static(path.join(__dirname, 'public'), { dotfiles: 'deny', index: 'index.html' }));

const TOKEN_TTL_MS = 12 * 60 * 60 * 1000;
const TOKENS_FILE = path.join(__dirname, 'tokens.json');

const tokens = new Map();
const tokensByUser = new Map();

// Bearer tokens used to live only in memory, so every restart of the panel
// silently logged the console out ("unauthorized" on the next save).
const saveTokens = () => {
  try {
    fs.writeFileSync(TOKENS_FILE, JSON.stringify([...tokens.entries()]));
  } catch { /* ignore */ }
};

const loadTokens = () => {
  try {
    const raw = JSON.parse(fs.readFileSync(TOKENS_FILE, 'utf8'));
    if (!Array.isArray(raw)) return;
    for (const [token, record] of raw) {
      if (!record || record.expiresAt <= Date.now()) continue;
      tokens.set(token, record);
      tokensByUser.set(String(record.discordId), token);
    }
  } catch { /* no saved tokens */ }
};

loadTokens();

const dropToken = (value) => {
  const record = tokens.get(value);
  tokens.delete(value);
  if (record) tokensByUser.delete(record.discordId);
  saveTokens();
};

const fingerprint = (req) =>
  crypto.createHash('sha256').update(String(req.get('user-agent') || '')).digest('hex');

const issueToken = (record, req) => {
  const previous = tokensByUser.get(String(record.discordId));
  if (previous) tokens.delete(previous);

  const token = crypto.randomBytes(32).toString('hex');
  tokens.set(token, {
    user: record.username || 'staff',
    discordId: String(record.discordId),
    fp: fingerprint(req),
    expiresAt: Date.now() + TOKEN_TTL_MS,
  });
  tokensByUser.set(String(record.discordId), token);
  saveTokens();
  return token;
};

const readToken = (req) => {
  const header = String(req.get('authorization') || '');
  if (!header.startsWith('Bearer ')) return null;
  const value = header.slice(7).trim();
  const record = tokens.get(value);
  if (!record) return null;
  if (record.expiresAt <= Date.now()) {
    dropToken(value);
    return null;
  }
  if (record.fp !== fingerprint(req)) {
    dropToken(value);
    logSecurity('token_fingerprint_mismatch', req, { discordId: record.discordId });
    return null;
  }
  return { token: value, ...record };
};

const requireAuth = (req, res, next) => {
  if (req.session && req.session.admin) return next();
  if (readToken(req)) return next();
  res.status(401).json({ error: 'unauthorized' });
};

/* ---------- discord bot gate ---------- */

const botConfigured = () => BOT_SECRET.length >= 16 && !/^replace/i.test(BOT_SECRET);

const requireBot = (req, res, next) => {
  if (!botConfigured()) {
    return res.status(503).json({ error: 'bot integration not configured (config.json: botSecret)' });
  }
  const given = Buffer.from(String(req.get('x-bot-secret') || ''), 'utf8');
  const expected = Buffer.from(BOT_SECRET, 'utf8');
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
    logSecurity('bot_auth_failed', req);
    return res.status(401).json({ error: 'unauthorized' });
  }
  next();
};

/* ---------- auth routes ---------- */

const passphraseOk = (given) => {
  if (!PANEL_PASSPHRASE) return true;
  const supplied = Buffer.from(String(given || ''), 'utf8');
  const expected = Buffer.from(PANEL_PASSPHRASE, 'utf8');
  return supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected);
};

const LOGIN_LOCK_KEY = 'login-lock';
const loginBreaker = () => {
  const entry = buckets.get(LOGIN_LOCK_KEY);
  if (entry && entry.resetAt > Date.now()) return true;
  return false;
};

app.get('/api/panel-config', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ passphraseRequired: Boolean(PANEL_PASSPHRASE), lockdown: false });
});

app.post('/api/login', limitLogin, (req, res) => {
  if (loginBreaker()) {
    logSecurity('login_lockdown', req);
    return res.status(429).json({ error: 'panel locked for a few minutes after repeated failures' });
  }

  const { key, passphrase } = req.body || {};
  if (typeof key !== 'string' || key.trim().length < 8) {
    return res.status(400).json({ error: 'key required' });
  }

  if (!passphraseOk(passphrase)) {
    const failures = (buckets.get('login-failures') || { count: 0, resetAt: Date.now() + 600000 });
    const entry = failures.resetAt > Date.now()
      ? { count: failures.count + 1, resetAt: failures.resetAt }
      : { count: 1, resetAt: Date.now() + 600000 };
    if (entry.count >= 25) {
      buckets.set(LOGIN_LOCK_KEY, { count: 1, resetAt: Date.now() + 10 * 60 * 1000 });
      logSecurity('login_lockdown_triggered', req, { failures: entry.count });
    }
    buckets.set('login-failures', entry);
    logSecurity('login_failed', req, { reason: 'passphrase' });
    return res.status(401).json({ error: 'invalid credentials' });
  }

  const result = keys.consume(key, { onlyDiscordId: OWNER_DISCORD_ID || undefined });
  if (!result.ok) {
    logSecurity('login_failed', req, { reason: result.reason });
    return res.status(401).json({ error: 'invalid or expired key' });
  }

  req.session.regenerate((err) => {
    if (err) return res.status(500).json({ error: 'session error' });
    req.session.admin = true;
    req.session.discordId = result.record.discordId;
    req.session.user = result.record.username || 'staff';
    req.session.createdAt = Date.now();
    req.session.save(() => {
      const token = issueToken(result.record, req);
      logSecurity('login_success', req, { discordId: result.record.discordId });
      res.json({ ok: true, user: req.session.user, token });
    });
  });
});

app.post('/api/logout', (req, res) => {
  const bearer = readToken(req);
  if (bearer) dropToken(bearer.token);
  req.session.destroy(() => res.json({ ok: true }));
});

app.get('/api/session', (req, res) => {
  const bearer = readToken(req);
  if (bearer) return res.json({ admin: true, user: bearer.user });
  const admin = !!(req.session && req.session.admin);
  res.json({ admin, user: admin ? req.session.user || 'staff' : null });
});

/* ---------- bot routes ---------- */

app.get('/api/bot/health', requireBot, (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ ok: true, uptime: Math.round(process.uptime()) });
});

app.post('/api/bot/key', requireBot, (req, res) => {
  res.set('Cache-Control', 'no-store');
  const { discordId, username } = req.body || {};
  if (!/^\d{5,25}$/.test(String(discordId || ''))) {
    return res.status(400).json({ error: 'valid discordId required' });
  }

  if (OWNER_DISCORD_ID && String(discordId) !== OWNER_DISCORD_ID) {
    logSecurity('bot_key_forbidden', req, { discordId: String(discordId) });
    return res.status(403).json({ error: 'keys are owner-only' });
  }

  const ttlHours = Number(CONFIG.keyTtlHours) > 0 ? Number(CONFIG.keyTtlHours) : keys.DEFAULT_TTL_HOURS;
  const created = keys.create({
    discordId: String(discordId),
    username: typeof username === 'string' ? username : '',
    ttlHours,
  });

  if (!created.ok) {
    return res.status(409).json({
      error: 'key already active',
      expiresAt: created.expiresAt,
      createdAt: created.createdAt,
    });
  }

  res.json({
    ok: true,
    key: created.key,
    expiresAt: created.expiresAt,
    replacedPreviousKey: false,
    ttlHours,
  });
});

app.get('/api/bot/key/:discordId', requireBot, (req, res) => {
  const discordId = String(req.params.discordId || '');
  if (!/^\d{5,25}$/.test(discordId)) return res.status(400).json({ error: 'valid discordId required' });
  res.json(keys.status(discordId));
});

app.post('/api/bot/revoke', requireBot, (req, res) => {
  const { discordId } = req.body || {};
  if (!/^\d{5,25}$/.test(String(discordId || ''))) {
    return res.status(400).json({ error: 'valid discordId required' });
  }
  res.json({ ok: true, revoked: keys.revoke(String(discordId)) });
});

/* ---------- releases ---------- */

app.post('/api/logo', requireAuth, logoUpload.single('logo'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'image required (max 5mb)' });
  res.json({ ok: true, file: req.file.filename });
});

app.get('/logos/:file', (req, res) => {
  const name = path.basename(String(req.params.file || ''));
  if (!name || name.startsWith('.')) return res.status(404).end();
  const filePath = path.join(UPLOAD_DIR, 'logos', name);
  if (!fs.existsSync(filePath)) return res.status(404).end();
  res.sendFile(filePath);
});

const finalizeRelease = async ({ req, fields, filePath, originalName, size }) => {
  const sha256 = await sha256File(filePath);
  const release = {
    id: crypto.randomBytes(8).toString('hex'),
    title: String(fields.title || 'untitled').slice(0, 120),
    version: String(fields.version || '').slice(0, 40),
    category: String(fields.category || 'other').slice(0, 40),
    description: String(fields.description || '').slice(0, 4000),
    size,
    sha256,
    date: new Date().toISOString(),
    filename: path.basename(filePath),
    originalName: sanitize(originalName),
  };

  // The download always keeps the uploaded file's real name and extension —
  // a custom name without one produced files people could not run.
  release.downloadName = release.originalName;

  const logo = String(fields.logo || '').trim().slice(0, 300);
  if (/^(https?:\/\/|\/)/i.test(logo)) release.logo = logo;

  const logoFile = path.basename(String(fields.logoFile || '').trim());
  if (logoFile && fs.existsSync(path.join(UPLOAD_DIR, 'logos', logoFile))) {
    release.logoFile = logoFile;
  }

  const releases = readReleases();
  releases.unshift(release);
  writeReleases(releases);

  const actor = readToken(req);
  logSecurity('release_upload', req, {
    id: release.id,
    size: release.size,
    by: actor ? actor.user : (req.session && req.session.user) || 'session',
  });

  publishSite();
  return publicRelease(release);
};

app.post('/api/upload', requireAuth, upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'no file' });

  try {
    const release = await finalizeRelease({
      req,
      fields: req.body || {},
      filePath: req.file.path,
      originalName: req.file.originalname,
      size: req.file.size,
    });
    res.json({ ok: true, release });
  } catch (error) {
    logSecurity('upload_failed', req, { message: error.message });
    res.status(500).json({ error: 'could not finalise upload' });
  }
});

app.patch('/api/releases/:id', requireAuth, upload.single('file'), async (req, res) => {
  const releases = readReleases();
  const index = releases.findIndex((r) => r.id === req.params.id);
  if (index === -1) return res.status(404).json({ error: 'not found' });

  const release = releases[index];
  const fields = req.body || {};

  if (typeof fields.title === 'string' && fields.title.trim()) release.title = fields.title.trim().slice(0, 120);
  if (typeof fields.version === 'string') release.version = fields.version.trim().slice(0, 40);
  if (typeof fields.category === 'string' && fields.category.trim()) release.category = fields.category.trim().slice(0, 40);
  if (typeof fields.description === 'string') release.description = fields.description.slice(0, 4000);

  release.downloadName = release.originalName;

  const logoFile = path.basename(String(fields.logoFile || '').trim());
  if (logoFile && fs.existsSync(path.join(UPLOAD_DIR, 'logos', logoFile))) {
    release.logoFile = logoFile;
  }

  if (req.file) {
    const oldPath = path.join(UPLOAD_DIR, release.filename);
    try { fs.unlinkSync(oldPath); } catch { /* missing is fine */ }

    release.filename = req.file.filename;
    release.originalName = sanitize(req.file.originalname);
    release.downloadName = release.originalName;
    release.size = req.file.size;
    release.sha256 = await sha256File(req.file.path);
    release.date = new Date().toISOString();
  }

  writeReleases(releases);

  logSecurity('release_update', req, { id: release.id });
  publishSite();

  res.json({ ok: true, release: publicRelease(release) });
});

/* ---------- chunked upload (big files) ---------- */

app.post('/api/upload/init', requireAuth, (req, res) => {
  const { name, size } = req.body || {};
  const total = Number(size);
  if (!Number.isFinite(total) || total <= 0) {
    return res.status(400).json({ error: 'size required' });
  }
  if (total > (CONFIG.maxUploadBytes || 10 * 1024 * 1024 * 1024)) {
    return res.status(413).json({ error: 'file too large' });
  }

  const id = crypto.randomBytes(12).toString('hex');
  const partPath = path.join(PART_DIR, id + '.part');
  fs.writeFileSync(partPath, '');

  uploads.set(id, {
    path: partPath,
    name: sanitize(name || 'upload.bin'),
    size: total,
    received: 0,
    createdAt: Date.now(),
  });

  for (const [key, entry] of uploads) {
    if (Date.now() - entry.createdAt > 6 * 60 * 60 * 1000) {
      try { fs.unlinkSync(entry.path); } catch {}
      uploads.delete(key);
    }
  }

  res.json({ ok: true, id });
});

app.put('/api/upload/chunk/:id', requireAuth, express.raw({ type: '*/*', limit: '32mb' }), (req, res) => {
  const entry = uploads.get(req.params.id);
  if (!entry) return res.status(404).json({ error: 'upload not found' });

  const chunk = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  if (!chunk.length) return res.status(400).json({ error: 'empty chunk' });

  if (entry.received + chunk.length > entry.size) {
    return res.status(413).json({ error: 'chunk exceeds declared size' });
  }

  fs.appendFileSync(entry.path, chunk);
  entry.received += chunk.length;
  res.json({ ok: true, received: entry.received, size: entry.size });
});

app.put('/api/upload/complete/:id', requireAuth, async (req, res) => {
  const entry = uploads.get(req.params.id);
  if (!entry) return res.status(404).json({ error: 'upload not found' });
  if (entry.received !== entry.size) {
    return res.status(400).json({ error: 'incomplete upload' });
  }

  const storedName = crypto.randomBytes(6).toString('hex') + '_' + entry.name;
  const target = path.join(UPLOAD_DIR, storedName);

  try {
    fs.renameSync(entry.path, target);
  } catch {
    fs.copyFileSync(entry.path, target);
    fs.unlinkSync(entry.path);
  }
  uploads.delete(req.params.id);

  try {
    const release = await finalizeRelease({
      req,
      fields: req.body || {},
      filePath: target,
      originalName: entry.name,
      size: entry.size,
    });
    res.json({ ok: true, release });
  } catch (error) {
    logSecurity('upload_failed', req, { message: error.message });
    res.status(500).json({ error: 'could not finalise upload' });
  }
});

app.get('/api/releases', (req, res) => {
  res.json(readReleases().map(publicRelease));
});

app.get('/download/:id', (req, res) => {
  const release = readReleases().find((r) => r.id === req.params.id);
  if (!release) return res.status(404).json({ error: 'not found' });

  const filePath = path.resolve(UPLOAD_DIR, release.filename);
  if (!filePath.startsWith(path.resolve(UPLOAD_DIR) + path.sep)) {
    logSecurity('download_traversal', req, { id: req.params.id });
    return res.status(400).json({ error: 'bad path' });
  }
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'file missing' });
  res.download(filePath, release.downloadName || release.originalName);
});

app.delete('/api/releases/:id', requireAuth, (req, res) => {
  const releases = readReleases();
  const idx = releases.findIndex((r) => r.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'not found' });
  const [release] = releases.splice(idx, 1);
  fs.unlink(path.join(UPLOAD_DIR, release.filename), () => {});
  writeReleases(releases);
  const actor = readToken(req);
  logSecurity('release_delete', req, {
    id: release.id,
    by: actor ? actor.user : (req.session && req.session.user) || 'session',
  });
  publishSite();
  res.json({ ok: true });
});

/* ---------- discord verification ---------- */

const VERIFY_FILE = path.join(__dirname, 'verifications.json');

const readVerifications = () => {
  try {
    const data = JSON.parse(fs.readFileSync(VERIFY_FILE, 'utf8'));
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
};

const saveVerifications = (data) => {
  try {
    fs.writeFileSync(VERIFY_FILE, JSON.stringify(data, null, 2));
  } catch { /* ignore */ }
};

const BOT_TOKEN_FILE = path.join(
  process.env.LOCALAPPDATA || __dirname,
  'anonimal',
  'discord.token',
);

const readBotToken = () => {
  if (process.env.DISCORD_TOKEN) return process.env.DISCORD_TOKEN;
  try {
    return fs.readFileSync(BOT_TOKEN_FILE, 'utf8').trim();
  } catch {
    return '';
  }
};

app.post('/api/verify-code', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const { code, redirect } = req.body || {};

  if (typeof code !== 'string' || code.length < 10) {
    return res.status(400).json({ error: 'missing code' });
  }

  const clientId = String(process.env.CLIENT_ID || CONFIG.clientId || '');
  const clientSecret = String(process.env.CLIENT_SECRET || CONFIG.clientSecret || '');
  if (!clientId || !clientSecret) {
    return res.status(503).json({ error: 'oauth not configured (CLIENT_SECRET missing)' });
  }

  try {
    const body = new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: 'authorization_code',
      code,
      redirect_uri: String(redirect || ''),
    });

    const tokenRes = await fetch('https://discord.com/api/v10/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });

    if (!tokenRes.ok) {
      logSecurity('verify_code_exchange_failed', req, { status: tokenRes.status });
      return res.status(401).json({ error: 'discord rejected the code' });
    }

    const tokenData = await tokenRes.json();
    const accessToken = tokenData.access_token;
    if (!accessToken) return res.status(401).json({ error: 'no access token' });

    try {
      const meRes = await fetch('https://discord.com/api/v10/users/@me', {
        headers: { Authorization: 'Bearer ' + accessToken },
      });
      if (meRes.ok) {
        const profile = await meRes.json();
        const store = readVerifications();
        store[profile.id] = {
          username: profile.username,
          accessToken,
          refreshToken: tokenData.refresh_token || '',
          expiresAt: Date.now() + (Number(tokenData.expires_in) || 604800) * 1000,
          updatedAt: new Date().toISOString(),
        };
        saveVerifications(store);
      }
    } catch { /* ignore */ }

    req.body.access_token = accessToken;
    return verifyWithToken(req, res, accessToken);
  } catch {
    return res.status(502).json({ error: 'discord unreachable' });
  }
});

app.post('/api/verify', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const { access_token: accessToken } = req.body || {};

  if (typeof accessToken !== 'string' || accessToken.length < 20) {
    return res.status(400).json({ error: 'missing token' });
  }

  return verifyWithToken(req, res, accessToken);
});

const verifyWithToken = async (req, res, accessToken) => {

  const botToken = readBotToken();
  if (!botToken) return res.status(503).json({ error: 'bot not configured' });

  const guildId = process.env.VERIFY_GUILD_ID || CONFIG.verifyGuildId;
  const roleId = process.env.VERIFY_ROLE_ID || CONFIG.verifyRoleId;
  if (!guildId || !roleId) return res.status(503).json({ error: 'verification not configured' });

  try {
    const meRes = await fetch('https://discord.com/api/v10/users/@me', {
      headers: { Authorization: 'Bearer ' + accessToken },
    });
    if (!meRes.ok) return res.status(401).json({ error: 'invalid discord token' });
    const me = await meRes.json();

    const memberRes = await fetch(
      'https://discord.com/api/v10/guilds/' + guildId + '/members/' + me.id,
      { headers: { Authorization: 'Bot ' + botToken } },
    );

    // Not in the server yet: add them with the token they just authorised,
    // and hand them the verified role in the same request.
    if (memberRes.status === 404) {
      const join = await fetch(
        'https://discord.com/api/v10/guilds/' + guildId + '/members/' + me.id,
        {
          method: 'PUT',
          headers: {
            Authorization: 'Bot ' + botToken,
            'Content-Type': 'application/json',
            'X-Audit-Log-Reason': 'verification',
          },
          body: JSON.stringify({ access_token: accessToken, roles: [roleId] }),
        },
      );

      if (join.status === 201 || join.status === 204) {
        logSecurity('verify_join', req, { discordId: me.id });
        return res.json({ ok: true, user: me.username, joined: true });
      }

      logSecurity('verify_join_failed', req, { discordId: me.id, status: join.status });
      return res.status(502).json({ error: 'could not add you to the server — re-verify to grant join access' });
    }

    const add = await fetch(
      'https://discord.com/api/v10/guilds/' + guildId + '/members/' + me.id + '/roles/' + roleId,
      {
        method: 'PUT',
        headers: {
          Authorization: 'Bot ' + botToken,
          'X-Audit-Log-Reason': 'verification',
        },
      },
    );

    if (add.status === 204) {
      logSecurity('verify_success', req, { discordId: me.id });
      return res.json({ ok: true, user: me.username, joined: false });
    }

    logSecurity('verify_failed', req, { discordId: me.id, status: add.status });
    return res.status(502).json({ error: 'could not assign the role' });
  } catch {
    return res.status(502).json({ error: 'discord unreachable' });
  }
};

/* ---------- evacuation ---------- */

const refreshUserToken = async (record) => {
  if (record.expiresAt && record.expiresAt > Date.now() + 60000) return record.accessToken;

  const clientId = String(process.env.CLIENT_ID || CONFIG.clientId || '');
  const clientSecret = String(process.env.CLIENT_SECRET || CONFIG.clientSecret || '');
  if (!clientId || !clientSecret || !record.refreshToken) return '';

  try {
    const res = await fetch('https://discord.com/api/v10/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: 'refresh_token',
        refresh_token: record.refreshToken,
      }),
    });
    if (!res.ok) return '';
    const data = await res.json();
    return data.access_token || '';
  } catch {
    return '';
  }
};

const removeVerifiedRole = async (userId) => {
  const botToken = readBotToken();
  const guildId = process.env.VERIFY_GUILD_ID || CONFIG.verifyGuildId;
  const roleId = process.env.VERIFY_ROLE_ID || CONFIG.verifyRoleId;
  if (!botToken || !guildId || !roleId) return;

  try {
    await fetch(
      'https://discord.com/api/v10/guilds/' + guildId + '/members/' + userId + '/roles/' + roleId,
      {
        method: 'DELETE',
        headers: {
          Authorization: 'Bot ' + botToken,
          'X-Audit-Log-Reason': 'verification revoked (bot deauthorised)',
        },
      },
    );
  } catch { /* ignore */ }
};

// Discord sends no event when someone deauthorises an app, so probe the stored
// tokens: a 401 means the token was revoked and the role comes off.
const sweepVerifications = async () => {
  const store = readVerifications();
  const ids = Object.keys(store);
  if (!ids.length) return;

  for (const userId of ids) {
    const record = store[userId];
    const token = await refreshUserToken(record);

    if (!token) {
      await removeVerifiedRole(userId);
      delete store[userId];
      logSecurity('verify_deauthorised', { ip: '-', get: () => '' }, { discordId: userId });
      continue;
    }

    try {
      const me = await fetch('https://discord.com/api/v10/users/@me', {
        headers: { Authorization: 'Bearer ' + token },
      });

      if (me.status === 401) {
        await removeVerifiedRole(userId);
        delete store[userId];
      } else if (me.ok) {
        const profile = await me.json();
        store[userId].username = profile.username;
      }
    } catch { /* network hiccup, try next sweep */ }
  }

  saveVerifications(store);
};

setTimeout(() => { sweepVerifications().catch(() => {}); }, 60 * 1000);
setInterval(() => { sweepVerifications().catch(() => {}); }, 6 * 60 * 60 * 1000);

app.post('/api/bot/evac', requireBot, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const rawInvite = String((req.body && req.body.invite) || '').trim();
  const directGuild = String((req.body && req.body.guildId) || '').trim();

  const botToken = readBotToken();
  if (!botToken) return res.status(503).json({ error: 'bot token missing' });

  try {
    let guildId = '';
    let guildName = '';

    if (/^\d{15,25}$/.test(directGuild)) {
      guildId = directGuild;
      guildName = 'this server';
    } else {
      const code = rawInvite.split('/').filter(Boolean).pop() || '';
      if (!code) return res.status(400).json({ error: 'invite or guildId required' });

      const inviteRes = await fetch(
        'https://discord.com/api/v10/invites/' + encodeURIComponent(code) + '?with_counts=true',
        { headers: { Authorization: 'Bot ' + botToken } },
      );
      if (!inviteRes.ok) return res.status(404).json({ error: 'invalid or expired invite' });

      const inviteData = await inviteRes.json();
      if (!inviteData.guild) return res.status(400).json({ error: 'that invite is not for a server' });

      guildId = inviteData.guild.id;
      guildName = inviteData.guild.name;
    }

    const guilds = await fetch('https://discord.com/api/v10/users/@me/guilds', {
      headers: { Authorization: 'Bot ' + botToken },
    }).then((r) => (r.ok ? r.json() : []));

    if (!Array.isArray(guilds) || !guilds.some((g) => g.id === guildId)) {
      return res.status(409).json({ error: 'bot is not in ' + guildName + ' — invite it there first' });
    }

    const match = guilds.find((g) => g.id === guildId);
    if (match && match.name) guildName = match.name;

    const store = readVerifications();
    const requested = Array.isArray(req.body && req.body.users)
      ? req.body.users.map(String)
      : String((req.body && req.body.users) || '')
          .split(/[\s,]+/)
          .filter(Boolean);

    const ids = requested.length
      ? requested.filter((id) => store[id])
      : Object.keys(store);

    const unknown = requested.filter((id) => !store[id]);
    let added = 0;
    let failed = 0;

    for (const userId of ids) {
      try {
        const token = await refreshUserToken(store[userId]);
        if (!token) { failed += 1; continue; }

        const put = await fetch(
          'https://discord.com/api/v10/guilds/' + guildId + '/members/' + userId,
          {
            method: 'PUT',
            headers: {
              Authorization: 'Bot ' + botToken,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ access_token: token }),
          },
        );

        if (put.status === 201 || put.status === 204) added += 1;
        else failed += 1;
      } catch {
        failed += 1;
      }
    }

    logSecurity('evac', req, { guildId, added, failed });
    res.json({ ok: true, guild: guildName, added, failed, total: ids.length, unknown });
  } catch {
    res.status(502).json({ error: 'discord unreachable' });
  }
});

/* ---------- console bundle (auth only) ---------- */

const CONSOLE_DIR = path.join(__dirname, 'console');

app.get('/console/view.html', requireAuth, (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.sendFile(path.join(CONSOLE_DIR, 'view.html'));
});

app.get('/console/app.js', requireAuth, (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.sendFile(path.join(CONSOLE_DIR, 'app.js'));
});

app.use('/api', (req, res) => res.status(404).json({ error: 'not found' }));
app.use((req, res) => res.status(404).send('not found'));

app.listen(CONFIG.port, '0.0.0.0', () => {
  console.log('legacy listening on :' + CONFIG.port);
  if (!botConfigured()) console.warn('warning: botSecret is not set — /api/bot/* is disabled');
  if (!HTTPS) console.warn('note: https=false — set it to true behind TLS for secure cookies + HSTS');
});
