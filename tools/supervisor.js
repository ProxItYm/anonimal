#!/usr/bin/env node
/*
 * Runs the panel and the Discord bot in one container/host process,
 * restarting either one if it exits. Used for hosted deployments.
 */

const { spawn } = require('child_process');
const path = require('path');

const ROOT = path.join(__dirname, '..');

const children = [];

const start = (name, script, cwd) => {
  const child = spawn(process.execPath, [script], {
    cwd,
    env: process.env,
    stdio: 'inherit',
  });

  child.on('exit', (code) => {
    console.error('[' + name + '] exited (' + code + '), restarting in 3s');
    setTimeout(() => {
      const index = children.indexOf(child);
      if (index !== -1) children.splice(index, 1);
      start(name, script, cwd);
    }, 3000);
  });

  children.push(child);
  console.log('[' + name + '] started');
};

start('panel', 'server.js', ROOT);
setTimeout(() => start('bot', 'bot.js', path.join(ROOT, 'discord-bot')), 3000);

const shutdown = () => {
  for (const child of children) {
    try { child.kill(); } catch { /* ignore */ }
  }
  process.exit(0);
};

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
