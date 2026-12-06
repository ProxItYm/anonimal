# Anonimal staff panel bot

A persistent account panel for the private staff channel.

    /panel  ->  posts the panel in the current channel (owner only)
                Generate key | Revoke key

- **Generate key** — mints a one-time key for the staff console at /admin.html.
  Only the presser sees it. One key per user: pressing again invalidates the
  previous one.
- **Revoke key** — deletes your own unused key.
- Keys are removed from the store the moment they are used to sign in.
- Keys expire after "keyTtlHours" in ../config.json (24h by default); only a
  SHA-256 hash is stored in ../keys.json.
- /panel edits the existing message instead of spamming a second one
  (channel -> message id kept in panel-messages.json).

## Access

    OWNER_ID          can place the panel with /panel and always use it
    STAFF_ROLE_ID     when set, only that role may press the buttons
    (empty)           channel permissions are the gate — keep the channel private

## Setup

.env:

    DISCORD_TOKEN=...
    CLIENT_ID=...
    GUILD_ID=...            optional, single guild
    API_URL=http://localhost:3000
    PANEL_URL=https://yourdomain.com   (empty = no link shown in the panel)
    OWNER_ID=...
    STAFF_ROLE_ID=          optional
    BOT_SECRET=...          must match ../config.json

Run:

    cd discord-bot
    npm install
    npm start

Then open the private staff channel and run /panel once.

Commands are registered per guild (no global copy, so no duplicate entry) and
on guildCreate for any new server.

Invite:

    https://discord.com/api/oauth2/authorize?client_id=CLIENT_ID&permissions=0&scope=bot%20applications.commands

## Panel endpoints used

    GET  /api/bot/health      liveness + secret check
    POST /api/bot/key         { discordId, username } -> { key, expiresAt, replacedPreviousKey }
    POST /api/bot/revoke      { discordId } -> { revoked }

Sign-in (public):

    POST /api/login  { key }

Attempts are limited to 10 per IP per 15 minutes. Keys are single use.

## Panel hardening (server side)

config.json:

    "https": false          true behind TLS -> secure cookies + HSTS
    "trustProxy": false     true behind nginx/Cloudflare -> real client IPs
    "adminAllowlist": []    optional IP allowlist for admin routes
    "keyTtlHours": 24

Server enforces: strict CSP, nosniff, frame deny, no-referrer, COOP/CORP,
permissions policy, noindex on admin, no-store on API, SameSite=Strict httpOnly
session cookies, CSRF origin checks, per-IP rate limits, hashed one-time keys,
SHA-256 download paths pinned to the upload folder, and a security.log trail.

## Break-glass access

    node tools/genkey.js <yourDiscordId>

Invalidates the key the bot issued to the same Discord id.
