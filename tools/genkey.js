#!/usr/bin/env node
/*
 * Break-glass key generator for the Anonimal staff console.
 * Use it when the Discord bot is unavailable and you still need into the panel.
 *
 *   node tools/genkey.js <discordId> [username] [ttlHours]
 */

const keys = require('../keys');

const [discordId, username = 'cli', ttlHoursArg] = process.argv.slice(2);

if (!/^\d{5,25}$/.test(String(discordId || ''))) {
  console.error('usage: node tools/genkey.js <discordId> [username] [ttlHours]');
  process.exit(1);
}

const ttlHours = Number(ttlHoursArg) || keys.DEFAULT_TTL_HOURS;
const result = keys.create({ discordId, username, ttlHours, replace: true });

console.log('');
console.log('  staff console key : ' + result.key);
console.log('  discord id        : ' + discordId);
console.log('  expires           : ' + new Date(result.expiresAt).toLocaleString());
console.log('  single use        : yes — removed on first successful sign-in');
if (result.replaced) console.log('  note              : previous key for this user was invalidated');
console.log('');
