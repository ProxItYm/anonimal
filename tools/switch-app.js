#!/usr/bin/env node
/*
 * Switch the bot to a different Discord application.
 *   node tools/switch-app.js <token> <applicationId> [guildId]
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const ENV = path.join(ROOT, 'discord-bot', '.env');
const VAULT = path.join(process.env.LOCALAPPDATA || os.homedir(), 'anonimal');

const [token, clientId, guildId] = process.argv.slice(2);

if (!token || !/^[A-Za-z0-9._-]{20,}$/.test(token)) {
  console.error('usage: node tools/switch-app.js <token> <applicationId> [guildId]');
  process.exit(1);
}
if (!clientId || !/^\d{15,25}$/.test(clientId)) {
  console.error('applicationId must be a snowflake');
  process.exit(1);
}

fs.mkdirSync(VAULT, { recursive: true });

const tokenPath = path.join(VAULT, 'discord.token');
try {
  execFileSync('icacls', [tokenPath, '/inheritance:r', '/grant:r', process.env.USERNAME + ':(F)'], { stdio: 'ignore' });
} catch { /* file may not exist yet */ }

fs.writeFileSync(tokenPath, token.trim());

let env = fs.readFileSync(ENV, 'utf8');
env = env.replace(/^DISCORD_TOKEN=.*$/m, 'DISCORD_TOKEN=');
env = env.replace(/^CLIENT_ID=.*$/m, 'CLIENT_ID=' + clientId);
if (guildId) env = env.replace(/^GUILD_ID=.*$/m, 'GUILD_ID=' + guildId);
fs.writeFileSync(ENV, env);

try {
  execFileSync('icacls', [path.join(VAULT, 'discord.token'), '/inheritance:r', '/grant:r', process.env.USERNAME + ':(R)'], { stdio: 'ignore' });
} catch { /* ignore */ }

// restart the bot
try {
  const list = execFileSync('powershell.exe', [
    '-NoProfile',
    '-Command',
    "Get-CimInstance Win32_Process -Filter \"Name = 'node.exe'\" | Where-Object { $_.CommandLine -like '*bot.js*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }",
  ]);
} catch { /* ignore */ }

const child = spawn('node', ['bot.js'], {
  cwd: path.join(ROOT, 'discord-bot'),
  detached: true,
  stdio: 'ignore',
  windowsHide: true,
});
child.unref();

console.log('switched to application ' + clientId);
console.log('bot token stored in ' + path.join(VAULT, 'discord.token'));
console.log('bot restarted');
