# Anonimal

A small, self-hosted release index with a key-protected staff console.
The public site lists releases; the panel lets staff upload and remove them.
Access keys are issued by a Discord bot and burned on first sign-in.

## Features

- **Public site** — animated dark UI, live search, category filter, per-card
  SHA-256 copy, download endpoint.
- **Staff console** — stats, upload form with progress, release table with
  search and delete. Protected by one-time keys.
- **Discord panel** — a persistent message in your staff channel with
  **Generate key** / **Revoke key** buttons. One active key per user, single
  use, 24h TTL, hashed at rest.
- **Hardening** — strict CSP, CSRF origin checks, per-IP rate limits,
  SameSite=Strict sessions, noindex on admin, traversal-guarded downloads,
  and a security.log audit trail.

## Layout

    server.js              express app: pages, auth, bot API, releases
    keys.js                key mint/redeem/revoke (SHA-256 hashed)
    config.json            runtime config (git-ignored, copy the example)
    public/                index.html, style.css, app.js, admin.*, assets/
    discord-bot/           bot.js, slash command, panel message
    tools/genkey.js        break-glass key generator
    uploads/               release files (git-ignored)

## Setup

1. Install and configure:

       npm install
       copy config.example.json config.json
       # set botSecret + sessionSecret to long random strings

2. Start the panel:

       npm start            # http://localhost:3000

3. Configure the bot:

       cd discord-bot
       npm install
       copy .env.example .env
       # DISCORD_TOKEN, CLIENT_ID, OWNER_ID, BOT_SECRET (same as config.json)

4. Run the bot:

       npm start

5. In your private staff channel, run /panel once. The bot posts the panel.

## Access rules

- OWNER_ID can place the panel with /panel and always use it.
- STAFF_ROLE_ID, when set, is required to press the buttons.
- Without it, channel permissions are the gate — keep the channel private.
- One key per user. An active key must be used or revoked before a new one.
- Keys die the moment they sign in.

Break-glass when Discord is down:

    node tools/genkey.js <discordId> [username] [ttlHours]

## Security config

    "https": false          true behind TLS -> secure cookies + HSTS
    "trustProxy": false     true behind nginx/Cloudflare -> real client IPs
    "adminAllowlist": []    optional IP list for admin routes
    "keyTtlHours": 24       key lifetime

## Environment

Requires Node 18+ (global fetch, AbortSignal.timeout).

## License

No rights reserved.

## Deploy

### Render (one click)

    https://render.com/deploy?repo=https://github.com/ProxItYm/anonimal

The blueprint in render.yaml creates a Node web service. Add two environment
variables in the dashboard when prompted:

    BOT_SECRET       same value as discord-bot/.env
    SESSION_SECRET   any long random string

HTTPS and TRUST_PROXY are already set by the blueprint. Point the bot at the
deployed URL by setting API_URL in discord-bot/.env.

### Persistent storage

The free plan has an ephemeral filesystem: releases.json, keys.json and
uploads/ reset on restart. For durable data, use a paid instance with a disk
mounted at /var/data, then set:

    UPLOAD_DIR=/var/data/uploads

and symlink or copy releases.json / keys.json into the same volume on boot.

### Anywhere with Docker

    docker build -t anonimal .
    docker run -p 3000:3000 -e BOT_SECRET=... -e SESSION_SECRET=... anonimal

### Config precedence

config.json values are used when present; environment variables override them:

    PORT, BOT_SECRET, SESSION_SECRET, KEY_TTL_HOURS, UPLOAD_DIR,
    MAX_UPLOAD_BYTES, HTTPS, TRUST_PROXY

This lets hosts like Render run without a config.json at all.
