const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const KEYS_FILE = path.join(__dirname, 'keys.json');

// 32 symbols, so a byte maps to a symbol with no modulo bias.
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const PREFIX = 'ANML';
const DEFAULT_TTL_HOURS = 24;

const load = () => {
  try {
    const raw = fs.readFileSync(KEYS_FILE, 'utf8');
    const data = JSON.parse(raw);
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
};

const save = (list) => {
  fs.writeFileSync(KEYS_FILE, JSON.stringify(list, null, 2));
};

const normalize = (raw) => String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

const hash = (raw) => crypto.createHash('sha256').update(normalize(raw)).digest('hex');

const generateKey = () => {
  const bytes = crypto.randomBytes(15);
  const groups = [];
  for (let g = 0; g < 3; g++) {
    let part = '';
    for (let i = 0; i < 5; i++) part += ALPHABET[bytes[g * 5 + i] & 31];
    groups.push(part);
  }
  return PREFIX + '-' + groups.join('-');
};

const expiryOf = (entry) => {
  const value = Date.parse(entry.expiresAt);
  return Number.isFinite(value) ? value : 0;
};

const prune = (list, now) => list.filter((entry) => expiryOf(entry) > now);

/*
 * One active key per user, hard.
 * If a live key already exists, nothing is minted: the caller gets the expiry
 * back and must revoke it (or use it) first. "replace" is reserved for the
 * break-glass CLI, never for the Discord panel.
 */
const create = ({ discordId, username = '', ttlHours = DEFAULT_TTL_HOURS, replace = false }) => {
  if (!discordId) throw new Error('discordId required');

  const now = Date.now();
  const list = prune(load(), now);
  const existing = list.find((entry) => entry.discordId === String(discordId));

  if (existing && !replace) {
    return { ok: false, reason: 'exists', expiresAt: existing.expiresAt, createdAt: existing.createdAt };
  }

  const remaining = list.filter((entry) => entry.discordId !== String(discordId));
  const key = generateKey();
  const record = {
    hash: hash(key),
    discordId: String(discordId),
    username: String(username).slice(0, 64),
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + Math.max(1, Number(ttlHours) || DEFAULT_TTL_HOURS) * 3600 * 1000).toISOString(),
  };

  remaining.push(record);
  save(remaining);

  return { ok: true, key, expiresAt: record.expiresAt, replaced: Boolean(existing) };
};

// Single use: a valid key is removed the moment it is redeemed.
const consume = (raw, { onlyDiscordId } = {}) => {
  const digest = hash(raw);
  const now = Date.now();
  const list = load();
  const index = list.findIndex((entry) => entry.hash === digest);

  if (index === -1) return { ok: false, reason: 'invalid' };

  const record = list[index];

  if (onlyDiscordId && String(record.discordId) !== String(onlyDiscordId)) {
    return { ok: false, reason: 'forbidden' };
  }

  if (!(expiryOf(record) > now)) {
    list.splice(index, 1);
    save(prune(list, now));
    return { ok: false, reason: 'expired' };
  }

  list.splice(index, 1);
  save(prune(list, now));
  return { ok: true, record };
};

const revoke = (discordId) => {
  const now = Date.now();
  const list = prune(load(), now);
  const remaining = list.filter((entry) => entry.discordId !== String(discordId));
  const removed = remaining.length !== list.length;
  if (removed) save(remaining);
  return removed;
};

const status = (discordId) => {
  const now = Date.now();
  const list = prune(load(), now);
  const entry = list.find((item) => item.discordId === String(discordId)) || null;
  if (!entry) return { active: false };
  return { active: true, createdAt: entry.createdAt, expiresAt: entry.expiresAt };
};

module.exports = {
  KEYS_FILE,
  DEFAULT_TTL_HOURS,
  normalize,
  hash,
  create,
  consume,
  revoke,
  status,
};
