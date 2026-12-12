const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  Client,
  GatewayIntentBits,
  PermissionsBitField,
  REST,
  Routes,
  SlashCommandBuilder,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  ChannelType,
  MessageFlags,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  Partials,
  version: discordVersion,
} = require('discord.js');
require('dotenv').config();

const TOKEN_FILE =
  process.env.DISCORD_TOKEN_FILE ||
  path.join(process.env.LOCALAPPDATA || os.homedir(), 'anonimal', 'discord.token');

const readTokenFile = () => {
  try {
    return fs.readFileSync(TOKEN_FILE, 'utf8').trim();
  } catch {
    return '';
  }
};

const TOKEN =
  process.env.DISCORD_TOKEN ||
  process.env.BOT_TOKEN ||
  process.env.TOKEN ||
  readTokenFile() ||
  '';
const CLIENT_ID =
  process.env.CLIENT_ID ||
  process.env.APPLICATION_ID ||
  process.env.BOT_CLIENT_ID ||
  '';
const GUILD_ID = process.env.GUILD_ID || '';
let API_URL = (process.env.API_URL || 'http://localhost:3000').replace(/\/+$/, '');

// When hosted away from the panel, discover its public origin from the site
// so a tunnel restart doesn't strand the bot.
const discoverApi = async () => {
  if (String(process.env.API_DISCOVERY || 'true').toLowerCase() === 'false') return;
  try {
    const res = await fetch(
      'https://proxitym.github.io/anonimal/api.js?ts=' + Date.now(),
      { signal: AbortSignal.timeout(8000) },
    );
    if (!res.ok) return;
    const text = await res.text();
    const match = /ANONIMAL_API\s*=\s*"([^"]+)"/.exec(text);
    if (match && match[1] && !match[1].includes('localhost')) {
      API_URL = match[1].replace(/\/+$/, '');
      console.log('[bot] panel api discovered: ' + API_URL);
      return;
    }
  } catch { /* fall through to the raw file */ }

  // CDN-cached pages can lag behind; raw.githubusercontent is always current.
  try {
    const res = await fetch(
      'https://raw.githubusercontent.com/ProxItYm/anonimal/main/panel-url.txt?ts=' + Date.now(),
      { signal: AbortSignal.timeout(8000) },
    );
    if (!res.ok) return;
    const text = (await res.text()).trim();
    if (/^https?:\/\//i.test(text) && !text.includes('localhost')) {
      API_URL = text.replace(/\/+$/, '');
      console.log('[bot] panel api discovered (raw): ' + API_URL);
    }
  } catch { /* keep configured value */ }
};
const PANEL_URL = (process.env.PANEL_URL || '').trim().replace(/\/+$/, '');

const isPublicUrl = (value) =>
  /^https?:\/\//i.test(value) && !/\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:|\/|$)/i.test(value);

const PANEL_PUBLIC = isPublicUrl(PANEL_URL) ? PANEL_URL : '';
const BOT_SECRET = process.env.BOT_SECRET || '';
const OWNER_ID = process.env.OWNER_ID || '';
const COOLDOWN_MS = 10 * 1000;
const TICK = String.fromCharCode(96);

const STATE_FILE = path.join(__dirname, 'panel-messages.json');

if (!TOKEN || !CLIENT_ID || !BOT_SECRET) {
  const missing = [];
  if (!TOKEN) missing.push('DISCORD_TOKEN (or BOT_TOKEN)');
  if (!CLIENT_ID) missing.push('CLIENT_ID');
  if (!BOT_SECRET) missing.push('BOT_SECRET');

  console.error('[bot] missing env: ' + missing.join(', '));
  console.error('[bot] visible keys: ' + Object.keys(process.env).filter((k) => k.indexOf('DISCORD') === 0 || k.indexOf('BOT') === 0 || k.indexOf('CLIENT') === 0).join(', '));
  process.exit(1);
}

let ownerId = OWNER_ID;
const cooldowns = new Map();

/* ---------- panel state ---------- */

const loadState = () => {
  try {
    const data = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
};

const saveState = (state) => {
  try {
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
  } catch (error) {
    console.error('[bot] could not save panel state:', error.message);
  }
};

/* ---------- panel API ---------- */

const apiOnce = async (pathname, { method = 'GET', body } = {}) => {
  const res = await fetch(API_URL + pathname, {
    method,
    headers: {
      'content-type': 'application/json',
      'x-bot-secret': BOT_SECRET,
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(8000),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const error = new Error(data.error || 'HTTP ' + res.status);
    error.status = res.status;
    error.data = data;
    throw error;
  }
  return data;
};

// The panel is reached through a quick tunnel whose hostname changes whenever
// cloudflared restarts — a stale origin shows up as a plain network failure.
const isUnreachable = (error) =>
  error.name === 'TimeoutError' ||
  /fetch failed|ENOTFOUND|ECONNREFUSED|EAI_AGAIN/i.test(String(error.message)) ||
  error.status === 502 ||
  error.status === 530;

const api = async (pathname, options = {}) => {
  try {
    return await apiOnce(pathname, options);
  } catch (error) {
    if (!isUnreachable(error)) throw error;

    const before = API_URL;
    await discoverApi();

    if (API_URL === before) throw error;
    console.log('[bot] panel origin moved, retrying against ' + API_URL);
    return apiOnce(pathname, options);
  }
};

const errorText = (error) => {
  if (isUnreachable(error)) return 'The panel is unreachable — its tunnel has probably moved. Try again in a minute.';
  if (error.status === 401) return 'The bot secret does not match the panel. Check BOT_SECRET.';
  if (error.status === 503) return 'The panel has no bot secret configured. Add one to config.json.';
  if (error.name === 'TimeoutError') return 'The panel did not respond. Is it running?';
  return 'Request failed: ' + error.message;
};

/* ---------- access ---------- */

// Owner only. Nobody else can mint a key, regardless of role or channel access.
const canUsePanel = (member) => Boolean(member && member.roles && ownerId && member.id === ownerId);

/* ---------- verification ---------- */

const VERIFY_ROLE_NAME = process.env.VERIFY_ROLE_NAME || 'veRified';

const verifyRoleOf = (guild) =>
  guild.roles.cache.find((role) => role.name.toLowerCase() === VERIFY_ROLE_NAME.toLowerCase()) || null;

const VERIFY_REDIRECT =
  process.env.VERIFY_REDIRECT || 'https://proxitym.github.io/anonimal/verify.html';

const verifyPanelPayload = () => {
  const url =
    'https://discord.com/oauth2/authorize?client_id=' + CLIENT_ID +
    '&response_type=code&scope=identify%20guilds.join&prompt=consent&redirect_uri=' + encodeURIComponent(VERIFY_REDIRECT);

  const embed = new EmbedBuilder()
    .setColor(0x8b7dff)
    .setTitle('Verification')
    .setDescription(
      'Press Verify, authorise Legacy with your Discord account, and the rest of the server unlocks.\n\n' +
      'You will see a Discord screen asking to confirm — accept it and you are in.',
    )
    .setFooter({ text: 'Legacy — verification takes one click' });

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setLabel('Verify')
      .setStyle(ButtonStyle.Link)
      .setURL(url),
  );

  return { embeds: [embed], components: [row] };
};

/* ---------- talk (speak as the bot) ---------- */

const talkCooldown = new Map();

/* ---------- panel message ---------- */

const panelPayload = () => {
  const embed = new EmbedBuilder()
    .setColor(0x2b2d31)
    .setTitle('Legacy panel')
    .setDescription('One-time access keys for the Legacy console.')
    .addFields(
      {
        name: 'Generate key',
        value: 'One key per person. Only you can see it. Use it or revoke it before you can make another.',
      },
      {
        name: 'Revoke key',
        value: 'Deletes your unused key so you can generate a fresh one.',
      },
    );

  if (PANEL_PUBLIC) {
    embed.addFields({ name: 'Sign in', value: PANEL_PUBLIC + '/admin.html' });
  }

  embed.setFooter({
    text: PANEL_PUBLIC
      ? 'Keys are single use and are deleted the moment you sign in.'
      : 'Keys are single use and are deleted the moment you sign in.',
  });

  const buttons = [
    new ButtonBuilder()
      .setCustomId('staff:generate')
      .setLabel('Generate key')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId('staff:revoke')
      .setLabel('Revoke key')
      .setStyle(ButtonStyle.Danger),
  ];

  if (PANEL_PUBLIC) {
    buttons.push(
      new ButtonBuilder()
        .setLabel('Open panel')
        .setStyle(ButtonStyle.Link)
        .setURL(PANEL_PUBLIC + '/admin.html'),
    );
  }

  return { embeds: [embed], components: [new ActionRowBuilder().addComponents(buttons)] };
};

/* ---------- command ---------- */

const panelCommand = new SlashCommandBuilder()
  .setName('panel')
  .setDescription('Post the staff account panel in this channel')
  .setDMPermission(false);

const roleallCommand = new SlashCommandBuilder()
  .setName('roleall')
  .setDescription('Give a role to every member')
  .setDMPermission(false)
  .setDefaultMemberPermissions(PermissionsBitField.Flags.Administrator)
  .addRoleOption((option) =>
    option.setName('role').setDescription('Role to hand out').setRequired(true),
  );

const banCommand = new SlashCommandBuilder()
  .setName('ban')
  .setDescription('Ban a user by ID')
  .setDMPermission(false)
  .setDefaultMemberPermissions(PermissionsBitField.Flags.Administrator)
  .addStringOption((option) =>
    option.setName('user_id').setDescription('Discord user ID').setRequired(true),
  )
  .addStringOption((option) =>
    option.setName('reason').setDescription('Reason').setRequired(false),
  );

const roleCommand = new SlashCommandBuilder()
  .setName('role')
  .setDescription('Give a member a role')
  .setDMPermission(false)
  .setDefaultMemberPermissions(PermissionsBitField.Flags.Administrator)
  .addUserOption((option) =>
    option.setName('user').setDescription('Member').setRequired(true),
  )
  .addRoleOption((option) =>
    option.setName('role').setDescription('Role to give').setRequired(true),
  );

const membersCommand = new SlashCommandBuilder()
  .setName('members')
  .setDescription('Show how many members the server has')
  .setDMPermission(false);

const evacCommand = new SlashCommandBuilder()
  .setName('pull')
  .setDescription('Pull every verified user into this server')
  .setDMPermission(false)
  .setDefaultMemberPermissions(PermissionsBitField.Flags.Administrator);

const evacUserCommand = new SlashCommandBuilder()
  .setName('pulluser')
  .setDescription('Pull specific verified users into this server')
  .setDMPermission(false)
  .setDefaultMemberPermissions(PermissionsBitField.Flags.Administrator)
  .addStringOption((option) =>
    option
      .setName('users')
      .setDescription('User IDs, comma separated')
      .setRequired(true),
  );

const applyCommand = new SlashCommandBuilder()
  .setName('apply')
  .setDescription('Apply for Legacy staff — happens in your DMs')
  .setDMPermission(true);

const verifyPanelCommand = new SlashCommandBuilder()
  .setName('verifypanel')
  .setDescription('Post the verification panel in this channel')
  .setDMPermission(false)
  .setDefaultMemberPermissions(PermissionsBitField.Flags.Administrator);

const unbanCommand = new SlashCommandBuilder()
  .setName('unban')
  .setDescription('Unban a user by ID')
  .setDMPermission(false)
  .setDefaultMemberPermissions(PermissionsBitField.Flags.Administrator)
  .addStringOption((option) =>
    option.setName('user_id').setDescription('Banned user ID').setRequired(true),
  )
  .addStringOption((option) =>
    option.setName('reason').setDescription('Reason').setRequired(false),
  );

const kickCommand = new SlashCommandBuilder()
  .setName('kick')
  .setDescription('Kick a member (not a ban)')
  .setDMPermission(false)
  .setDefaultMemberPermissions(PermissionsBitField.Flags.Administrator)
  .addStringOption((option) =>
    option.setName('user_id').setDescription('User mention or ID').setRequired(true),
  )
  .addStringOption((option) =>
    option.setName('reason').setDescription('Reason').setRequired(false),
  );

const muteCommand = new SlashCommandBuilder()
  .setName('mute')
  .setDescription('Timeout a user and DM them')
  .setDMPermission(false)
  .setDefaultMemberPermissions(PermissionsBitField.Flags.Administrator)
  .addStringOption((option) =>
    option.setName('user_id').setDescription('Discord user ID').setRequired(true),
  )
  .addStringOption((option) =>
    option.setName('duration').setDescription('30s, 10m, 2h, 1d (max 28d)').setRequired(true),
  )
  .addStringOption((option) =>
    option.setName('reason').setDescription('Reason').setRequired(false),
  );

const dmroleCommand = new SlashCommandBuilder()
  .setName('dmrole')
  .setDescription('DM everyone who has a role')
  .setDMPermission(false)
  .setDefaultMemberPermissions(PermissionsBitField.Flags.Administrator)
  .addRoleOption((option) =>
    option.setName('role').setDescription('Role to message').setRequired(true),
  )
  .addStringOption((option) =>
    option.setName('message').setDescription('Message to send').setRequired(true),
  );

const dmallCommand = new SlashCommandBuilder()
  .setName('dmall')
  .setDescription('DM every member in the server')
  .setDMPermission(false)
  .setDefaultMemberPermissions(PermissionsBitField.Flags.Administrator)
  .addStringOption((option) =>
    option.setName('message').setDescription('Message to send').setRequired(true),
  );

const dmCommand = new SlashCommandBuilder()
  .setName('dm')
  .setDescription('Send a direct message as the bot')
  .setDMPermission(false)
  .setDefaultMemberPermissions(PermissionsBitField.Flags.Administrator)
  .addStringOption((option) =>
    option.setName('user_id').setDescription('User mention or ID').setRequired(true),
  )
  .addStringOption((option) =>
    option.setName('message').setDescription('Message to send').setRequired(true),
  );

const unmuteCommand = new SlashCommandBuilder()
  .setName('unmute')
  .setDescription('Remove a timeout from a user')
  .setDMPermission(false)
  .setDefaultMemberPermissions(PermissionsBitField.Flags.Administrator)
  .addStringOption((option) =>
    option.setName('user_id').setDescription('User mention or ID').setRequired(true),
  )
  .addStringOption((option) =>
    option.setName('reason').setDescription('Reason').setRequired(false),
  );

const talkCommand = new SlashCommandBuilder()
  .setName('talk')
  .setDescription('Say something as the bot')
  .setDMPermission(false)
  .addStringOption((option) =>
    option
      .setName('message')
      .setDescription('What is on your mind')
      .setRequired(true)
      .setMaxLength(400),
  );

const inviteUrl =
  'https://discord.com/api/oauth2/authorize?client_id=' + CLIENT_ID +
  '&permissions=0&scope=bot%20applications.commands';

const PREFIX_COMMANDS = String(process.env.PREFIX_COMMANDS || '').toLowerCase() === 'true';

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    // DirectMessages is separate from GuildMessages — without it the bot never
    // sees the DM answers in the staff application flow.
    GatewayIntentBits.DirectMessages,
    ...(PREFIX_COMMANDS ? [GatewayIntentBits.GuildMessages] : []),
    GatewayIntentBits.MessageContent,
  ],
  partials: [Partials.Channel, Partials.Message],
});

const rest = new REST({ version: '10' }).setToken(TOKEN);
const commandBody = () => [
  panelCommand.toJSON(),
  talkCommand.toJSON(),
  roleallCommand.toJSON(),
  roleCommand.toJSON(),
  membersCommand.toJSON(),
  banCommand.toJSON(),
  unbanCommand.toJSON(),
  verifyPanelCommand.toJSON(),
  evacCommand.toJSON(),
  evacUserCommand.toJSON(),
  kickCommand.toJSON(),
  dmCommand.toJSON(),
  dmallCommand.toJSON(),
  dmroleCommand.toJSON(),
  muteCommand.toJSON(),
  unmuteCommand.toJSON(),
];

const registerInGuild = async (guildId, label) => {
  await rest.put(Routes.applicationGuildCommands(CLIENT_ID, guildId), { body: commandBody() });
  console.log('[bot] /panel registered in ' + label + ' (' + guildId + ')');
};

let registered = false;

const resolveOwner = async () => {
  if (OWNER_ID) return OWNER_ID;
  const app = await client.application.fetch();
  const owner = app.owner;
  if (!owner) return '';
  return owner.ownerId || owner.id || '';
};

const onReady = async () => {
  if (registered) return;
  registered = true;
  console.log('[bot] logged in as ' + client.user.tag);

  try {
    ownerId = await resolveOwner();
    console.log('[bot] owner: ' + (ownerId || '(unresolved)'));
  } catch (error) {
    console.error('[bot] could not resolve application owner:', error.message);
  }

  try {
    const health = await api('/api/bot/health');
    console.log('[bot] panel reachable at ' + API_URL + ' (uptime ' + health.uptime + 's)');
  } catch (error) {
    console.error('[bot] panel check failed:', errorText(error));
  }

  const guilds = [...client.guilds.cache.values()];
  console.log('[bot] in ' + guilds.length + ' guild(s): ' + (guilds.map((g) => g.name + ' (' + g.id + ')').join(', ') || 'none'));

  try {
    if (GUILD_ID) await registerInGuild(GUILD_ID, 'configured guild');
    for (const guild of guilds) {
      if (GUILD_ID && guild.id === GUILD_ID) continue;
      await registerInGuild(guild.id, guild.name);
    }
    // Guild-only registration avoids a duplicate global copy of /panel.
    await rest.put(Routes.applicationCommands(CLIENT_ID), { body: [] });
    console.log('[bot] global commands cleared (guild-scoped only)');
  } catch (error) {
    console.error('[bot] command registration failed:', error.message);
  }

  console.log('[bot] key issuing is owner-only (' + (ownerId || 'unresolved') + ')');

  if (!PANEL_PUBLIC) {
    console.log('[bot] PANEL_URL is not a public address — panel will omit the sign-in link');
  }

  // Refresh panels posted by earlier builds so the message always matches current copy.
  const panels = loadState();
  for (const [channelId, messageId] of Object.entries(panels)) {
    try {
      const channel = await client.channels.fetch(channelId).catch(() => null);
      if (!channel || !channel.isTextBased()) continue;
      await channel.messages.edit(messageId, panelPayload());
      console.log('[bot] panel refreshed in channel ' + channelId);
    } catch (error) {
      console.log('[bot] panel refresh skipped (' + channelId + '): ' + error.message);
    }
  }

  if (!guilds.length) console.log('[bot] no guild yet — invite it with: ' + inviteUrl);
};

client.on('guildCreate', async (guild) => {
  console.log('[bot] joined guild ' + guild.name + ' (' + guild.id + ')');
  try {
    await registerInGuild(guild.id, guild.name);
  } catch (error) {
    console.error('[bot] guild command registration failed:', error.message);
  }
});

/* ---------- auto-update ---------- */

const SYNC_MS = 10 * 60 * 1000;
const UPDATE_MS = 3 * 60 * 1000;
const UPDATE_SOURCE =
  process.env.UPDATE_SOURCE ||
  'https://raw.githubusercontent.com/ProxItYm/anonimal/main/discord-bot/bot.js';

const intervals = [];
const every = (fn, ms) => {
  const timer = setInterval(fn, ms);
  intervals.push(timer);
  return timer;
};

const syncCommandRegistrations = async () => {
  try {
    const guilds = [...client.guilds.cache.values()];
    if (GUILD_ID) await registerInGuild(GUILD_ID, 'configured guild');
    for (const guild of guilds) {
      if (GUILD_ID && guild.id === GUILD_ID) continue;
      await registerInGuild(guild.id, guild.name);
    }
    console.log('[bot] command registrations synced (' + guilds.length + ' guild(s))');
  } catch (error) {
    console.error('[bot] command sync failed:', error.message);
  }
};

const reloadSelf = () => {
  for (const timer of intervals) clearInterval(timer);
  intervals.length = 0;

  try { client.removeAllListeners(); } catch { /* ignore */ }
  try { client.destroy(); } catch { /* ignore */ }

  setTimeout(() => {
    try {
      delete require.cache[require.resolve(__filename)];
      require(__filename);
    } catch (error) {
      console.error('[bot] reload failed:', error.message);
    }
  }, 750);
};

let reloading = false;

const checkForUpdate = async () => {
  if (reloading) return;
  // Self-replacing is off: the host re-extracts the deployment image on every
  // restart, so a rewritten bot.js is lost and the bot restart-loops.
  if (String(process.env.AUTO_UPDATE || 'false').toLowerCase() !== 'true') return;

  try {
    const res = await fetch(UPDATE_SOURCE + '?ts=' + Date.now(), {
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      console.log('[bot] update source answered ' + res.status);
      return;
    }

    const remote = (await res.text()).replace(/\r\n/g, '\n');
    const local = fs.readFileSync(__filename, 'utf8').replace(/\r\n/g, '\n');
    if (remote.trim() === local.trim()) return;
    console.log('[bot] update found: local ' + local.length + ' -> remote ' + remote.length);

    try {
      new (require('vm').Script)(remote);
    } catch (error) {
      console.error('[bot] update rejected — syntax error: ' + error.message);
      return;
    }

    fs.writeFileSync(__filename + '.previous', local);
    fs.writeFileSync(__filename, remote);

    reloading = true;
    console.log('[bot] update applied — reloading');
    reloadSelf();
  } catch { /* offline or source unreachable — try again later */ }
};

/* ---------- prefix commands (Administrator only) ---------- */

const PREFIX = ',';
const HOME_GUILD_ID = process.env.HOME_GUILD_ID || '1572202081358581801';
const ANYWHERE = ['pull', 'pulluser'];

const parseDuration = (value) => {
  const match = /^(\d+)(s|m|h|d)$/i.exec(String(value || '').trim());
  if (!match) return null;
  const amount = Number(match[1]);
  const unit = match[2].toLowerCase();
  const ms = amount * { s: 1000, m: 60000, h: 3600000, d: 86400000 }[unit];
  if (!ms || ms <= 0) return null;

  // Discord rejects a timeout that lands even a second past 28 days.
  const MAX_TIMEOUT = 28 * 24 * 60 * 60 * 1000 - 60 * 1000;
  return Math.min(ms, MAX_TIMEOUT);
};

const parseInvite = (input) => {
  const raw = String(input || '').trim();
  const match =
    /(?:discord\.gg\/|discord\.com\/invite\/|discordapp\.com\/invite\/)([a-z0-9-]{2,32})/i.exec(raw) ||
    /^([a-z0-9-]{2,32})$/i.exec(raw);
  return match ? match[1] : '';
};

const parseUserId = (input) => {
  const raw = String(input || '').trim();
  const match = /^<@!?(\d+)>$/.exec(raw) || /^(\d{5,25})$/.exec(raw);
  return match ? match[1] : '';
};

const resolveRole = async (guild, input) => {
  const raw = String(input || '').trim();
  if (!raw) return null;

  try {
    await guild.roles.fetch();
  } catch { /* use whatever is cached */ }

  const mention = /^<@&(\d+)>/.exec(raw);
  const id = mention ? mention[1] : /^\d{5,25}$/.test(raw) ? raw : null;

  if (id) {
    const cached = guild.roles.cache.get(id);
    if (cached) return cached;
    try {
      return await guild.roles.fetch(id);
    } catch {
      return null;
    }
  }

  const name = raw.replace(/^@/, '').toLowerCase();
  return (
    guild.roles.cache.find((role) => role.name.toLowerCase() === name) ||
    guild.roles.cache.find((role) => role.name.toLowerCase().includes(name)) ||
    null
  );
};

const fetchMembersSafe = async (guild) => {
  const timeout = new Promise((resolve) => setTimeout(() => resolve(null), 25000));

  try {
    const members = await Promise.race([guild.members.fetch(), timeout]);
    if (!members) {
      console.log('[bot] member fetch timed out, using cache (' + guild.members.cache.size + ')');
      return guild.members.cache;
    }
    return members;
  } catch (error) {
    console.log('[bot] member fetch failed: ' + error.message);
    return guild.members.cache;
  }
};

const applyRoleToAll = async (guild, role, onProgress) => {
  const me = guild.members.me;

  if (!me.permissions.has(PermissionsBitField.Flags.ManageRoles)) {
    return { ok: false, error: 'i do not have Manage Roles.' };
  }
  if (role.managed) {
    return { ok: false, error: 'that role is managed by an integration.' };
  }
  if (role.position >= me.roles.highest.position) {
    return { ok: false, error: 'that role is above my highest role — move mine up.' };
  }

  const members = await fetchMembersSafe(guild);
  const queue = [...members.values()].filter(
    (member) => !member.user.bot && !member.roles.cache.has(role.id),
  );

  const total = queue.length;
  if (!total) return { ok: true, added: 0, failed: 0, total: 0 };

  let added = 0;
  let failed = 0;
  let lastError = '';
  let handled = 0;

  const worker = async () => {
    while (queue.length) {
      const member = queue.shift();
      try {
        await member.roles.add(role.id, 'roleall');
        added += 1;
      } catch (error) {
        failed += 1;
        lastError = error.message;
      }
      handled += 1;
      if (onProgress && handled % 25 === 0) onProgress(handled, total);
    }
  };

  await Promise.all(Array.from({ length: 10 }, worker));

  return { ok: true, added, failed, total, lastError };
};

// An admin can only hand out roles below their own highest role; the server
// owner is exempt because they already sit at the top.
const canAssignRole = (member, role) => {
  if (!member || !role || !member.roles || !member.roles.highest) return false;
  if (member.id === member.guild.ownerId) return true;
  return member.roles.highest.position > role.position;
};

const isAdmin = (member) =>
  Boolean(member && member.permissions && member.permissions.has(PermissionsBitField.Flags.Administrator));

/* ---------- welcome ---------- */

const WELCOME_CHANNEL_ID = process.env.WELCOME_CHANNEL_ID || '1579904977151860807';
const WELCOME_BANNER =
  process.env.WELCOME_BANNER_URL ||
  'https://proxitym.github.io/anonimal/assets/banner.png';

const sendWelcome = async (member, channelId) => {
  const channel = await client.channels.fetch(channelId).catch(() => null);
  if (!channel || !channel.isTextBased()) {
    console.log('[bot] welcome channel not reachable: ' + channelId);
    return false;
  }

  const created = Math.floor(member.user.createdTimestamp / 1000);

  const embed = new EmbedBuilder()
    .setColor(0x8b7dff)
    .setTitle('Welcome to Legacy')
    .setDescription(
      'Hey <@' + member.id + '>, welcome in.\n\n' +
      'You are member **#' + member.guild.memberCount + '**.',
    )
    .setThumbnail(member.user.displayAvatarURL({ size: 256 }))
    .setImage(WELCOME_BANNER)
    .addFields(
      {
        name: 'Start here',
        value: 'Grab a release from [the site](https://proxitym.github.io/anonimal/), read the rules, then say hi.',
      },
      { name: 'Account age', value: '<t:' + created + ':R>', inline: true },
    )
    .setFooter({ text: member.user.tag })
    .setTimestamp();

  await channel.send({
    content: '<@' + member.id + '>',
    embeds: [embed],
    allowedMentions: { users: [member.id] },
  });

  return true;
};

const WELCOME_STATE_FILE = path.join(__dirname, 'welcomed.json');

const loadWelcomed = () => {
  try {
    return new Set(JSON.parse(fs.readFileSync(WELCOME_STATE_FILE, 'utf8')));
  } catch {
    return new Set();
  }
};

const welcomed = loadWelcomed();

const saveWelcomed = () => {
  try {
    fs.writeFileSync(WELCOME_STATE_FILE, JSON.stringify([...welcomed].slice(-5000)));
  } catch { /* ignore */ }
};

const welcomeMember = async (member) => {
  if (!member || !member.user || member.user.bot) return false;
  if (welcomed.has(member.id)) return false;

  welcomed.add(member.id);
  saveWelcomed();

  try {
    const sent = await sendWelcome(member, WELCOME_CHANNEL_ID);
    console.log('[bot] welcome ' + (sent ? 'sent' : 'skipped') + ' for ' + member.user.tag);
    return sent;
  } catch (error) {
    console.error('[bot] welcome failed: ' + error.message);
    return false;
  }
};

client.on('guildMemberAdd', async (member) => {
  console.log('[bot] member join: guild=' + member.guild.id + ' home=' + HOME_GUILD_ID + ' user=' + member.user.tag);
  if (member.guild.id !== HOME_GUILD_ID) return;
  await welcomeMember(member);
});

// The gateway event is not reliable enough to be the only path — this sweep
// catches anyone who slipped through, including joins during a restart.
const WELCOME_SWEEP_MS = 60 * 1000;
let lastSweep = Date.now() - 10 * 60 * 1000;

const sweepWelcomes = async () => {
  const guild = client.guilds.cache.get(HOME_GUILD_ID);
  if (!guild) return;

  try {
    const members = await guild.members.fetch();
    for (const member of members.values()) {
      if (member.user.bot) continue;
      if (!member.joinedTimestamp || member.joinedTimestamp <= lastSweep) continue;
      await welcomeMember(member);
    }
  } catch (error) {
    console.error('[bot] welcome sweep failed: ' + error.message);
  }

  lastSweep = Date.now();
};

client.on('clientReady', () => {
  every(discoverApi, 5 * 60 * 1000);
  every(sweepWelcomes, WELCOME_SWEEP_MS);
  every(syncCommandRegistrations, SYNC_MS);
  every(checkForUpdate, UPDATE_MS);

  setTimeout(sweepWelcomes, 15000);
  setTimeout(checkForUpdate, 45000);
});

/* ---------- staff applications ---------- */

const APPLY_CHANNEL_ID = process.env.APPLY_CHANNEL_ID || '1580668090402865233';
const JUNIOR_SUPPORT_ROLE_ID = process.env.JUNIOR_SUPPORT_ROLE_ID || '1580675589659041965';
const SUPPORT_STAFF_ROLE_ID = process.env.SUPPORT_STAFF_ROLE_ID || '1579220417615372439';
const TICKET_STAFF_ROLE_IDS = [SUPPORT_STAFF_ROLE_ID, JUNIOR_SUPPORT_ROLE_ID];

const ticketStaffOverwrites = () =>
  TICKET_STAFF_ROLE_IDS.map((id) => ({
    id,
    allow: ['ViewChannel', 'SendMessages', 'ReadMessageHistory', 'AttachFiles'],
  }));

const hasTicketStaffRole = (member) =>
  !!member && TICKET_STAFF_ROLE_IDS.some((id) => member.roles.cache.has(id));
const REVIEW_CHANNEL_ID = process.env.REVIEW_CHANNEL_ID || '1580667804816900106';

const APPLY_QUESTIONS = [
  'Do you have any past experience of being a support staff?',
  'Do you understand that if you do not invite 5 people every 4 days you will get striked and if repeated demoted?',
  'Do you have any experience with coding?',
  'How active are you on a scale 1/10?',
  'How much time will you spend on the server every week?',
  'Do you understand if you are not seen active without approval for 5 days it will lead to a demotion?',
  'Any last questions?',
];

const APPLY_STATE_FILE = path.join(__dirname, 'applications.json');

const loadApplications = () => {
  try {
    const raw = JSON.parse(fs.readFileSync(APPLY_STATE_FILE, 'utf8'));
    const map = new Map();
    Object.entries(raw || {}).forEach(([id, app]) => map.set(id, app));
    return map;
  } catch {
    return new Map();
  }
};

const applications = loadApplications();
const dmSessions = new Map();

const saveApplications = () => {
  try {
    const out = {};
    applications.forEach((app, id) => { out[id] = app; });
    fs.writeFileSync(APPLY_STATE_FILE, JSON.stringify(out, null, 2));
  } catch { /* ignore */ }
};

// Rebuild DM routing after a restart so open applications keep working.
applications.forEach((app, id) => {
  if (app.status === 'open' && app.dmChannelId) dmSessions.set(app.dmChannelId, id);
});

const inviteCountOf = async (guild, userId) => {
  try {
    const invites = await guild.invites.fetch();
    let total = 0;
    invites.forEach((invite) => {
      if (invite.inviter && invite.inviter.id === userId) total += invite.uses || 0;
    });
    return total;
  } catch {
    return null;
  }
};

const applicationEmbed = (app, member) => {
  const embed = new EmbedBuilder()
    .setColor(0x000000)
    .setTitle('Staff Application')
    .setDescription('<@' + app.userId + '> — ' + app.userId)
    .addFields(
      { name: 'Joined server', value: '<t:' + Math.floor((member.joinedTimestamp || Date.now()) / 1000) + ':R>', inline: true },
      { name: 'Account created', value: '<t:' + Math.floor(member.user.createdTimestamp / 1000) + ':R>', inline: true },
      { name: 'Invites tracked', value: app.invites === null ? 'unknown' : String(app.invites), inline: true },
    );

  APPLY_QUESTIONS.forEach((question, index) => {
    const answer = (app.answers[index] || '—').slice(0, 1000);
    embed.addFields({ name: (index + 1) + '. ' + question, value: answer });
  });

  embed.setFooter({ text: 'Legacy staff applications • pending review' }).setTimestamp();

  return embed;
};

const applicationButtons = (userId, disabled) => [
  new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('apply:accept:' + userId).setLabel('Accept').setStyle(ButtonStyle.Success).setDisabled(disabled),
    new ButtonBuilder().setCustomId('apply:reject:' + userId).setLabel('Reject').setStyle(ButtonStyle.Danger).setDisabled(disabled),
    new ButtonBuilder().setCustomId('apply:accept-reason:' + userId).setLabel('Accept with reason').setStyle(ButtonStyle.Secondary).setDisabled(disabled),
    new ButtonBuilder().setCustomId('apply:reject-reason:' + userId).setLabel('Reject with reason').setStyle(ButtonStyle.Secondary).setDisabled(disabled),
    new ButtonBuilder().setCustomId('apply:ticket:' + userId).setLabel('Open ticket').setStyle(ButtonStyle.Primary).setDisabled(disabled),
  ),
];

const submitApplication = async (clientRef, userId) => {
  const app = applications.get(userId);
  if (!app) return;

  const guild = clientRef.guilds.cache.get(HOME_GUILD_ID) || clientRef.guilds.cache.first();
  if (!guild) return;

  const member = await guild.members.fetch(userId).catch(() => null);
  if (!member) return;

  app.invites = await inviteCountOf(guild, userId);
  app.status = 'pending';

  const channel = await clientRef.channels.fetch(REVIEW_CHANNEL_ID).catch(() => null);
  if (!channel) return;

  const message = await channel
    .send({ embeds: [applicationEmbed(app, member)], components: applicationButtons(userId, false) })
    .catch(() => null);

  if (message) {
    app.channelId = channel.id;
    app.messageId = message.id;
  }

  const dm = await clientRef.users.createDM(userId).catch(() => null);
  if (dm) dm.send('Application submitted. Staff will review it and DM you the outcome.').catch(() => {});

  dmSessions.delete(app.dmChannelId);
  saveApplications();
};

const decideApplication = async (interaction, userId, decision, reason) => {
  const app = applications.get(userId);
  if (!app) {
    return interaction.reply({ content: 'No application found for that user.', flags: MessageFlags.Ephemeral });
  }

  const accepted = decision === 'accept';
  const label = accepted ? 'accepted' : 'rejected';
  app.status = decision;
  saveApplications();

  const guild = interaction.guild;
  const member = guild ? await guild.members.fetch(userId).catch(() => null) : null;

  if (app.channelId && app.messageId) {
    const channel = await client.channels.fetch(app.channelId).catch(() => null);
    if (channel) {
      const message = await channel.messages.fetch(app.messageId).catch(() => null);
      if (message) {
        const embed = applicationEmbed(app, member || {
          joinedTimestamp: Date.now(),
          user: { createdTimestamp: Date.now(), id: userId },
        });
        embed.setColor(accepted ? 0xffffff : 0x111111);
        embed.addFields({
          name: 'Decision',
          value: (accepted ? 'Accepted' : 'Rejected') + ' by ' + interaction.user.tag + (reason ? ' — ' + reason : ''),
        });
        await message.edit({ embeds: [embed], components: applicationButtons(userId, true) }).catch(() => {});
      }
    }
  }

  if (accepted && member) {
    await member.roles
      .add(JUNIOR_SUPPORT_ROLE_ID, 'staff application accepted by ' + interaction.user.tag)
      .catch((error) => console.error('[bot] junior support role failed:', error.message));
  }

  const dm = await client.users.createDM(userId).catch(() => null);
  if (dm) {
    dm.send('Your staff application was **' + label + '**.' + (reason ? '\nReason: ' + reason : '')).catch(() => {});
  }

  return interaction.reply({ content: 'Application ' + label + '.', flags: MessageFlags.Ephemeral });
};

const applyPrompt = (app) =>
  app.step === -1
    ? 'Reply **yes** to continue.'
    : '**' + (app.step + 1) + '.** ' + APPLY_QUESTIONS[app.step];

const openApplicationDm = async (user, member) => {
  const dm = await user.createDM().catch(() => null);
  if (!dm) {
    return { ok: false, message: 'I cannot DM you — enable direct messages from server members.' };
  }

  const existing = applications.get(user.id);
  if (existing && existing.status === 'open' && Date.now() - (existing.startedAt || 0) < 10 * 60 * 1000) {
    existing.dmChannelId = dm.id;
    dmSessions.set(dm.id, user.id);
    saveApplications();
    await dm.send('Continuing your application.\n\n' + applyPrompt(existing)).catch(() => {});
    return { ok: true, message: 'Check your DMs — continuing where you left off.' };
  }

  const joined = member && member.joinedTimestamp ? member.joinedTimestamp : 0;
  if (joined) {
    const hours = Math.max(0, Math.floor((Date.now() - joined) / 3600000));
    if (hours < 24) {
      return {
        ok: false,
        message: 'You must have been in Legacy for at least 24 hours. You are at ' + hours + 'h.',
      };
    }
  }

  applications.set(user.id, {
    userId: user.id,
    step: -1,
    answers: [],
    startedAt: Date.now(),
    status: 'open',
    dmChannelId: dm.id,
  });
  dmSessions.set(dm.id, user.id);
  saveApplications();

  const delivered = await dm
    .send(
      '**Legacy staff application**\n\n' +
        'Before we start, you must be **13 or older** and able to **invite 5 people every 4 days**.\n\n' +
        'Reply **yes** to continue.',
    )
    .then(() => true)
    .catch(() => false);

  if (!delivered) {
    applications.delete(user.id);
    dmSessions.delete(dm.id);
    saveApplications();
    return { ok: false, message: 'Discord blocked the DM — allow direct messages from server members.' };
  }

  return { ok: true, message: 'Check your DMs — the application starts there.' };
};

client.on('messageCreate', async (message) => {
  if (message.guild || message.author.bot) return;

  let userId = dmSessions.get(message.channel.id);
  if (!userId) {
    for (const [id, app] of applications) {
      if (app.status === 'open' && app.dmChannelId === message.channel.id) {
        userId = id;
        dmSessions.set(message.channel.id, id);
        break;
      }
    }
  }
  if (!userId) return;

  const app = applications.get(userId);
  if (!app || app.status !== 'open') return;

  const text = String(message.content || '').trim();
  if (!text) return message.reply('Please type an answer.').catch(() => {});

  if (app.step === -1) {
    if (!/^y(es)?$/i.test(text)) {
      return message.reply('You must be 13 or older and able to invite 5 people every 4 days. Reply **yes** to continue.').catch(() => {});
    }
    app.step = 0;
    saveApplications();
    return message.reply('**1.** ' + APPLY_QUESTIONS[0]).catch(() => {});
  }

  app.answers.push(text.slice(0, 1000));
  app.step += 1;
  saveApplications();

  if (app.step < APPLY_QUESTIONS.length) {
    return message.reply('**' + (app.step + 1) + '.** ' + APPLY_QUESTIONS[app.step]).catch(() => {});
  }

  return submitApplication(client, userId);
});

/* ---------- anti-invite filter ---------- */

const ANTI_INVITE = String(process.env.ANTI_INVITE || 'true').toLowerCase() !== 'false';
const INVITE_PATTERN = /(?:discord\.(?:gg|com\/invite|app\.com\/invite)|discordapp\.com\/invite)\/[a-z0-9-]+/i;

client.on('messageCreate', async (message) => {
  if (!ANTI_INVITE) return;
  if (!message.guild || message.author.bot) return;
  if (!INVITE_PATTERN.test(message.content)) return;
  if (message.member && message.member.permissions.has(PermissionsBitField.Flags.Administrator)) return;

  try {
    await message.delete();
  } catch {
    return;
  }

  try {
    const notice = await message.channel.send(
      '<@' + message.author.id + '> discord invites are not allowed here.',
    );
    setTimeout(() => notice.delete().catch(() => {}), 5000);
  } catch { /* ignore */ }
});

client.on('messageCreate', async (message) => {
  try {
    if (!PREFIX_COMMANDS) return;
    if (!message.guild || message.author.bot) return;
    if (!message.content.startsWith(PREFIX)) return;

    const [name, ...args] = message.content.slice(PREFIX.length).trim().split(/\s+/);
    const command = String(name || '').toLowerCase();

    if (message.guild.id !== HOME_GUILD_ID && !ANYWHERE.includes(command)) {
      return message.reply('commands only work in Legacy.');
    }

    const adminCommands = ['roleall', 'role', 'ban', 'unban', 'kick', 'pull', 'pulluser', 'dm', 'dmall', 'dmrole', 'mute', 'unmute', 'testwelcome', 'commands'];
    const publicCommands = ['kiss', 'members'];
    if (!adminCommands.includes(command) && !publicCommands.includes(command)) return;

    if (command === 'kiss') {
      return message.reply('gng who are u tryna kiss :rofl:');
    }

    if (command === 'members') {
      const all = await fetchMembersSafe(message.guild);
      const bots = all.filter((m) => m.user.bot).size;
      return message.reply(
        '**' + all.size + '** members — ' + (all.size - bots) + ' humans, ' + bots + ' bots.',
      );
    }

    if (command === 'commands') {
      if (!isAdmin(message.member)) return message.reply('Gng ts aint for u');

      return message.reply(
        '**[ admin commands ]**\n' +
          ',roleall <@role | id | name>\n' +
          ',role <@user | id> <role name>\n' +
          ',members\n' +
          ',ban <@user | id> [reason]\n' +
          ',unban <user id> [reason]\n' +
          ',kick <@user | id> [reason]\n' +
          ',mute <@user | id> <10m|2h|28d> [reason]\n' +
          ',unmute <@user | id> [reason]\n' +
          ',dm <uid> <message>\n' +
          ',dmall <message>\n' +
          ',dmrole <role> <message>\n' +

          ',pull   (pull every verified user into this server)\n' +
          ',pulluser <id,id,id>\n' +
          ',commands\n\n' +
          '**[ everyone ]**\n' +
          ',members\n' +
          ',kiss\n\n' +
          'Slash forms of every admin command also exist: /roleall /ban /kick /mute /unmute /dm',
      );
    }

    const ownerOnly = command === 'pull' || command === 'pulluser';

    if (ownerOnly) {
      if (!ownerId || message.author.id !== ownerId) {
        return message.reply('owner only.');
      }
    } else if (!isAdmin(message.member)) {
      return message.reply('administrator only.');
    }

    if (command === 'roleall') {
      const role = await resolveRole(message.guild, args.join(' '));
      if (!role) return message.reply('usage: ,roleall <@role | role id | role name>');
      if (!canAssignRole(message.member, role)) {
        return message.reply('you cannot hand out a role above your own.');
      }

      const status = await message.reply('starting — ' + role.name + '…');
      let lastUpdate = 0;

      const result = await applyRoleToAll(message.guild, role, (handled, total) => {
        const now = Date.now();
        if (now - lastUpdate < 4000) return;
        lastUpdate = now;
        status.edit('working… ' + handled + '/' + total).catch(() => {});
      });

      if (!result.ok) return status.edit(result.error);
      if (!result.total) return status.edit('everyone already has ' + role.name + '.');

      return status.edit(
        'done — ' + result.added + ' added' +
          (result.failed ? ', ' + result.failed + ' failed (' + result.lastError + ')' : '') +
          ' of ' + result.total + '.',
      );
    }

    if (command === 'ban') {
      const target = parseUserId(args[0]);
      if (!target) return message.reply('usage: ,ban <@user | user id> [reason]');

      const reason = args.slice(1).join(' ') || 'no reason given';

      try {
        await message.guild.members.ban(target, { reason: reason + ' — by ' + message.author.tag });
      } catch (error) {
        return message.reply('could not ban: ' + error.message);
      }

      try {
        const user = await client.users.fetch(target);
        await user.send('You were banned from ' + message.guild.name + '. Reason: ' + reason).catch(() => {});
      } catch { /* ignore */ }

      return message.channel.send('banned ' + target + ' — ' + reason);
    }

    if (command === 'unmute') {
      const target = parseUserId(args[0]);
      const reason = args.slice(1).join(' ') || 'no reason given';

      if (!target) return message.reply('usage: ,unmute <@user | user id> [reason]');

      let member;
      try {
        member = await message.guild.members.fetch(target);
      } catch {
        return message.reply('that user is not in the server.');
      }

      if (!member.moderatable) return message.reply('i cannot unmute that member (role hierarchy).');
      if (!member.isCommunicationDisabled()) return message.reply('they are not muted.');

      try {
        await member.timeout(null, reason + ' — by ' + message.author.tag);
      } catch (error) {
        return message.reply('could not unmute: ' + error.message);
      }

      await member
        .send('You were unmuted in ' + message.guild.name + '. Reason: ' + reason)
        .catch(() => {});

      return message.channel.send('unmuted ' + member.user.tag + ' — ' + reason);
    }

    if (command === 'unban') {
      const target = parseUserId(args[0]);
      const reason = args.slice(1).join(' ') || 'no reason given';

      if (!target) return message.reply('usage: ,unban <user id> [reason]');

      let ban;
      try {
        ban = await message.guild.bans.fetch(target);
      } catch {
        return message.reply('that user is not banned.');
      }

      try {
        await message.guild.bans.remove(target, reason + ' — by ' + message.author.tag);
      } catch (error) {
        return message.reply('could not unban: ' + error.message);
      }

      return message.channel.send(
        'unbanned ' + (ban.user ? ban.user.tag : target) + ' — ' + reason,
      );
    }

    if (command === 'kick') {
      const target = parseUserId(args[0]);
      const reason = args.slice(1).join(' ') || 'no reason given';

      if (!target) return message.reply('usage: ,kick <@user | user id> [reason]');

      let member;
      try {
        member = await message.guild.members.fetch(target);
      } catch {
        return message.reply('that user is not in the server.');
      }

      if (!member.kickable) return message.reply('i cannot kick that member (role hierarchy).');

      try {
        await member.kick(reason + ' — by ' + message.author.tag);
      } catch (error) {
        return message.reply('could not kick: ' + error.message);
      }

      return message.channel.send('kicked ' + member.user.tag + ' — ' + reason);
    }

    if (command === 'dm') {
      const target = parseUserId(args[0]);
      const text = args.slice(1).join(' ').trim();

      if (!target || !text) return message.reply('usage: ,dm <@user | user id> <message>');
      if (text.length > 1900) return message.reply('message too long (1900 max).');

      let user;
      try {
        user = await client.users.fetch(target);
      } catch {
        return message.reply('could not find that user.');
      }

      try {
        await user.send(text);
      } catch {
        return message.reply('could not DM them — DMs are closed.');
      }

      try { await message.delete(); } catch { /* keep the command if delete fails */ }
      return message.channel.send('dm sent to ' + user.tag + '.');
    }

    if (command === 'role') {
      const target = parseUserId(args[0]);
      const roleInput = args.slice(1).join(' ');

      if (!target || !roleInput) {
        return message.reply('usage: ,role <@user | user id> <role name | @role>');
      }

      let member;
      try {
        member = await message.guild.members.fetch(target);
      } catch {
        return message.reply('that user is not in the server.');
      }

      const role = await resolveRole(message.guild, roleInput);
      if (!role) return message.reply('could not find that role.');
      if (!canAssignRole(message.member, role)) {
        return message.reply('you cannot hand out a role above your own.');
      }

      if (!message.guild.members.me.permissions.has(PermissionsBitField.Flags.ManageRoles)) {
        return message.reply('i do not have Manage Roles.');
      }
      if (role.managed) return message.reply('that role is managed by an integration.');
      if (role.position >= message.guild.members.me.roles.highest.position) {
        return message.reply('that role is above my highest role — move mine up.');
      }

      try {
        await member.roles.add(role.id, 'role by ' + message.author.tag);
      } catch (error) {
        return message.reply('could not add the role: ' + error.message);
      }

      return message.channel.send('gave ' + role.name + ' to ' + member.user.tag + '.');
    }

    if (command === 'pulluser') {
      const ids = args.join(' ').trim();
      if (!ids) return message.reply('usage: ,pulluser <id,id,id>');

      const status = await message.reply('pulling the selected users into this server…');

      try {
        const data = await api('/api/bot/evac', {
          method: 'POST',
          body: { guildId: message.guild.id, users: ids },
        });
        return status.edit(
          'pulled ' + data.added + ' of ' + data.total + ' into ' + data.guild +
            (data.failed ? ' — ' + data.failed + ' failed' : '') +
            (data.unknown && data.unknown.length ? ' — not verified: ' + data.unknown.join(', ') : ''),
        );
      } catch (error) {
        return status.edit('pull failed: ' + (error.message || 'unknown error'));
      }
    }

    if (command === 'pull') {
      const status = await message.reply('pulling every verified user into this server…');

      try {
        const data = await api('/api/bot/evac', {
          method: 'POST',
          body: { guildId: message.guild.id },
        });
        return status.edit(
          'pulled ' + data.added + ' of ' + data.total + ' into ' + data.guild +
            (data.failed ? ' — ' + data.failed + ' failed' : ''),
        );
      } catch (error) {
        return status.edit('pull failed: ' + (error.message || 'unknown error'));
      }
    }

    if (command === 'testwelcome') {
      try {
        const sent = await sendWelcome(message.member, WELCOME_CHANNEL_ID);
        return message.reply(sent ? 'welcome embed posted.' : 'welcome channel unreachable.');
      } catch (error) {
        return message.reply('welcome failed: ' + error.message);
      }
    }

    if (command === 'dmrole') {
      const role = await resolveRole(message.guild, args[0]);
      const text = args.slice(1).join(' ').trim();

      if (!role || !text) return message.reply('usage: ,dmrole <role | id> <message>');
      if (text.length > 1900) return message.reply('message too long (1900 max).');

      const status = await message.reply('starting — fetching members…');
      const members = await fetchMembersSafe(message.guild);
      const targets = [...members.values()].filter(
        (m) => !m.user.bot && m.roles.cache.has(role.id),
      );

      let sent = 0;
      let failed = 0;
      let handled = 0;

      for (const member of targets) {
        try {
          await member.send(text);
          sent += 1;
        } catch {
          failed += 1;
        }
        handled += 1;
        if (handled % 20 === 0) {
          status
            .edit('sending… ' + handled + '/' + targets.length + ' — ' + sent + ' sent, ' + failed + ' failed')
            .catch(() => {});
        }
      }

      return status.edit(
        'done — ' + sent + ' sent, ' + failed + ' failed (closed DMs) of ' + targets.length +
          ' with ' + role.name + '.',
      );
    }

    if (command === 'dmall') {
      const text = args.join(' ').trim();
      if (!text) return message.reply('usage: ,dmall <message>');
      if (text.length > 1900) return message.reply('message too long (1900 max).');

      const status = await message.reply('starting — fetching members…');
      const members = await fetchMembersSafe(message.guild);
      const targets = [...members.values()].filter((m) => !m.user.bot);

      let sent = 0;
      let failed = 0;
      let handled = 0;

      for (const member of targets) {
        try {
          await member.send(text);
          sent += 1;
        } catch {
          failed += 1;
        }
        handled += 1;
        if (handled % 20 === 0) {
          status
            .edit('sending… ' + handled + '/' + targets.length + ' — ' + sent + ' sent, ' + failed + ' failed')
            .catch(() => {});
        }
      }

      return status.edit(
        'done — ' + sent + ' sent, ' + failed + ' failed (closed DMs) of ' + targets.length + '.',
      );
    }

    if (command === 'mute') {
      const target = parseUserId(args[0]);
      const duration = parseDuration(args[1]);
      const reason = args.slice(2).join(' ') || 'no reason given';

      if (!target) {
        return message.reply('usage: ,mute <@user | user id> <10m|1h|2d> <reason>');
      }
      if (!duration) return message.reply('duration must look like 30s, 10m, 2h or 1d (max 28d).');

      let member;
      try {
        member = await message.guild.members.fetch(target);
      } catch {
        return message.reply('that user is not in the server.');
      }

      if (!member.moderatable) return message.reply('i cannot mute that member (role hierarchy).');

      try {
        await member.timeout(duration, reason + ' — by ' + message.author.tag);
      } catch (error) {
        return message.reply('could not mute: ' + error.message);
      }

      await member
        .send(
          'You were muted in ' + message.guild.name + ' for ' + args[1] + '.\nReason: ' + reason,
        )
        .catch(() => {});

      return message.channel.send('muted ' + member.user.tag + ' for ' + args[1] + ' — ' + reason);
    }
  } catch (error) {
    console.error('[bot] prefix command failed:', error);
  }
});

client.on('interactionCreate', async (interaction) => {
  try {
    if (interaction.isButton()) {
      console.log('[bot] button ' + interaction.customId + ' from ' + interaction.user.tag);
    }
    if (
      interaction.isChatInputCommand() &&
      interaction.guildId &&
      interaction.guildId !== HOME_GUILD_ID &&
      !ANYWHERE.includes(interaction.commandName)
    ) {
      return interaction.reply({
        content: 'commands only work in Legacy.',
        flags: MessageFlags.Ephemeral,
      });
    }

    if (interaction.isChatInputCommand() && interaction.commandName === 'panel') {
      if (!ownerId || interaction.user.id !== ownerId) {
        return interaction.reply({ content: 'Only the panel owner can place the panel.', flags: MessageFlags.Ephemeral });
      }

      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      const state = loadState();
      const payload = panelPayload();
      const channelId = interaction.channelId;
      let posted = false;

      if (state[channelId]) {
        try {
          await interaction.channel.messages.edit(state[channelId], payload);
          posted = true;
        } catch {
          posted = false;
        }
      }

      if (!posted) {
        const message = await interaction.channel.send(payload);
        state[channelId] = message.id;
        saveState(state);
      }

      return interaction.editReply(posted ? 'Panel refreshed in this channel.' : 'Panel posted in this channel.');
    }

    if (
      interaction.isChatInputCommand() &&
      ['roleall', 'role', 'ban', 'unban', 'kick', 'pull', 'pulluser', 'dm', 'dmall', 'dmrole', 'mute', 'unmute'].includes(interaction.commandName)
    ) {
      const ownerOnly = ['pull', 'pulluser'].includes(interaction.commandName);

      if (ownerOnly) {
        if (!ownerId || interaction.user.id !== ownerId) {
          return interaction.reply({ content: 'owner only.', flags: MessageFlags.Ephemeral });
        }
      } else if (!isAdmin(interaction.member)) {
        return interaction.reply({ content: 'administrator only.', flags: MessageFlags.Ephemeral });
      }

      if (interaction.commandName === 'role') {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const target = interaction.options.getUser('user', true);
        const role = interaction.options.getRole('role', true);

        if (!canAssignRole(interaction.member, role)) {
          return interaction.editReply('you cannot hand out a role above your own.');
        }
        if (role.managed) return interaction.editReply('that role is managed by an integration.');
        if (role.position >= interaction.guild.members.me.roles.highest.position) {
          return interaction.editReply('that role is above my highest role — move mine up.');
        }

        const member = await interaction.guild.members.fetch(target.id).catch(() => null);
        if (!member) return interaction.editReply('that user is not in the server.');

        try {
          await member.roles.add(role.id, 'role by ' + interaction.user.tag);
        } catch (error) {
          return interaction.editReply('could not add the role: ' + error.message);
        }

        return interaction.editReply('gave ' + role.name + ' to ' + target.tag + '.');
      }

      if (interaction.commandName === 'roleall') {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const role = interaction.options.getRole('role');

        if (!canAssignRole(interaction.member, role)) {
          return interaction.editReply('you cannot hand out a role above your own.');
        }

        let lastUpdate = 0;
        const result = await applyRoleToAll(interaction.guild, role, (handled, total) => {
          const now = Date.now();
          if (now - lastUpdate < 4000) return;
          lastUpdate = now;
          interaction.editReply('working… ' + handled + '/' + total).catch(() => {});
        });

        if (!result.ok) return interaction.editReply(result.error);
        if (!result.total) return interaction.editReply('everyone already has that role.');

        return interaction.editReply(
          'done — ' + result.added + ' added' +
            (result.failed ? ', ' + result.failed + ' failed (' + result.lastError + ')' : '') +
            ' of ' + result.total + '.',
        );
      }

      if (interaction.commandName === 'ban') {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const target = parseUserId(interaction.options.getString('user_id', true));
        const reason = interaction.options.getString('reason') || 'no reason given';

        if (!target) return interaction.editReply('that is not a user id.');

        try {
          await interaction.guild.members.ban(target, {
            reason: reason + ' — by ' + interaction.user.tag,
          });
        } catch (error) {
          return interaction.editReply('could not ban: ' + error.message);
        }

        try {
          const user = await client.users.fetch(target);
          await user.send('You were banned from ' + interaction.guild.name + '. Reason: ' + reason).catch(() => {});
        } catch { /* ignore */ }

        return interaction.editReply('banned ' + target + ' — ' + reason);
      }

      if (interaction.commandName === 'unmute') {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const target = parseUserId(interaction.options.getString('user_id', true));
        const reason = interaction.options.getString('reason') || 'no reason given';

        if (!target) return interaction.editReply('that is not a user id.');

        let member;
        try {
          member = await interaction.guild.members.fetch(target);
        } catch {
          return interaction.editReply('that user is not in the server.');
        }

        if (!member.moderatable) return interaction.editReply('i cannot unmute that member (role hierarchy).');
        if (!member.isCommunicationDisabled()) return interaction.editReply('they are not muted.');

        try {
          await member.timeout(null, reason + ' — by ' + interaction.user.tag);
        } catch (error) {
          return interaction.editReply('could not unmute: ' + error.message);
        }

        await member
          .send('You were unmuted in ' + interaction.guild.name + '. Reason: ' + reason)
          .catch(() => {});

        return interaction.editReply('unmuted ' + member.user.tag + ' — ' + reason);
      }

      if (interaction.commandName === 'pulluser') {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const users = interaction.options.getString('users', true).trim();

        try {
          const data = await api('/api/bot/evac', {
            method: 'POST',
            body: { guildId: interaction.guild.id, users },
          });
          return interaction.editReply(
            'pulled ' + data.added + ' of ' + data.total + ' into ' + data.guild +
              (data.failed ? ' — ' + data.failed + ' failed' : '') +
              (data.unknown && data.unknown.length ? ' — not verified: ' + data.unknown.join(', ') : ''),
          );
        } catch (error) {
          return interaction.editReply('pull failed: ' + (error.message || 'unknown error'));
        }
      }

      if (interaction.commandName === 'pull') {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });

        try {
          const data = await api('/api/bot/evac', {
            method: 'POST',
            body: { guildId: interaction.guild.id },
          });
          return interaction.editReply(
            'pulled ' + data.added + ' of ' + data.total + ' into ' + data.guild +
              (data.failed ? ' — ' + data.failed + ' failed' : ''),
          );
        } catch (error) {
          return interaction.editReply('pull failed: ' + (error.message || 'unknown error'));
        }
      }

      if (interaction.commandName === 'unban') {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const target = parseUserId(interaction.options.getString('user_id', true));
        const reason = interaction.options.getString('reason') || 'no reason given';

        if (!target) return interaction.editReply('that is not a user id.');

        let ban;
        try {
          ban = await interaction.guild.bans.fetch(target);
        } catch {
          return interaction.editReply('that user is not banned.');
        }

        try {
          await interaction.guild.bans.remove(target, reason + ' — by ' + interaction.user.tag);
        } catch (error) {
          return interaction.editReply('could not unban: ' + error.message);
        }

        return interaction.editReply(
          'unbanned ' + (ban.user ? ban.user.tag : target) + ' — ' + reason,
        );
      }

      if (interaction.commandName === 'kick') {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const target = parseUserId(interaction.options.getString('user_id', true));
        const reason = interaction.options.getString('reason') || 'no reason given';

        if (!target) return interaction.editReply('that is not a user id.');

        let member;
        try {
          member = await interaction.guild.members.fetch(target);
        } catch {
          return interaction.editReply('that user is not in the server.');
        }

        if (!member.kickable) return interaction.editReply('i cannot kick that member (role hierarchy).');

        try {
          await member.kick(reason + ' — by ' + interaction.user.tag);
        } catch (error) {
          return interaction.editReply('could not kick: ' + error.message);
        }

        return interaction.editReply('kicked ' + member.user.tag + ' — ' + reason);
      }

      if (interaction.commandName === 'dmrole') {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const role = interaction.options.getRole('role', true);
        const text = interaction.options.getString('message', true).trim();

        if (!text) return interaction.editReply('message required.');

        const members = await fetchMembersSafe(interaction.guild);
        const targets = [...members.values()].filter(
          (m) => !m.user.bot && m.roles.cache.has(role.id),
        );

        let sent = 0;
        let failed = 0;
        let handled = 0;

        for (const member of targets) {
          try {
            await member.send(text.slice(0, 1900));
            sent += 1;
          } catch {
            failed += 1;
          }
          handled += 1;
          if (handled % 20 === 0) {
            interaction
              .editReply('sending… ' + handled + '/' + targets.length + ' — ' + sent + ' sent, ' + failed + ' failed')
              .catch(() => {});
          }
        }

        return interaction.editReply(
          'done — ' + sent + ' sent, ' + failed + ' failed (closed DMs) of ' + targets.length +
            ' with ' + role.name + '.',
        );
      }

      if (interaction.commandName === 'dmall') {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const text = interaction.options.getString('message', true).trim();
        if (!text) return interaction.editReply('message required.');

        const members = await fetchMembersSafe(interaction.guild);
        const targets = [...members.values()].filter((m) => !m.user.bot);

        let sent = 0;
        let failed = 0;
        let handled = 0;

        for (const member of targets) {
          try {
            await member.send(text.slice(0, 1900));
            sent += 1;
          } catch {
            failed += 1;
          }
          handled += 1;
          if (handled % 20 === 0) {
            interaction
              .editReply('sending… ' + handled + '/' + targets.length + ' — ' + sent + ' sent, ' + failed + ' failed')
              .catch(() => {});
          }
        }

        return interaction.editReply(
          'done — ' + sent + ' sent, ' + failed + ' failed (closed DMs) of ' + targets.length + '.',
        );
      }

      if (interaction.commandName === 'dm') {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const target = parseUserId(interaction.options.getString('user_id', true));
        const text = interaction.options.getString('message', true).trim();

        if (!target || !text) return interaction.editReply('user and message required.');

        let user;
        try {
          user = await client.users.fetch(target);
        } catch {
          return interaction.editReply('could not find that user.');
        }

        try {
          await user.send(text.slice(0, 1900));
        } catch {
          return interaction.editReply('could not DM them — DMs are closed.');
        }

        return interaction.editReply('dm sent to ' + user.tag + '.');
      }

      if (interaction.commandName === 'mute') {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const target = parseUserId(interaction.options.getString('user_id', true));
        const rawDuration = interaction.options.getString('duration', true).trim();
        const reason = interaction.options.getString('reason') || 'no reason given';
        const duration = parseDuration(rawDuration);

        if (!target) return interaction.editReply('that is not a user id.');
        if (!duration) return interaction.editReply('duration must look like 30s, 10m, 2h or 1d (max 28d).');

        let member;
        try {
          member = await interaction.guild.members.fetch(target);
        } catch {
          return interaction.editReply('that user is not in the server.');
        }

        if (!member.moderatable) return interaction.editReply('i cannot mute that member (role hierarchy).');

        try {
          await member.timeout(duration, reason + ' — by ' + interaction.user.tag);
        } catch (error) {
          return interaction.editReply('could not mute: ' + error.message);
        }

        await member
          .send('You were muted in ' + interaction.guild.name + ' for ' + rawDuration + '.\nReason: ' + reason)
          .catch(() => {});

        return interaction.editReply('muted ' + member.user.tag + ' for ' + rawDuration + ' — ' + reason);
      }
    }

    if (interaction.isChatInputCommand() && interaction.commandName === 'verifypanel') {
      if (!isAdmin(interaction.member)) {
        return interaction.reply({ content: 'administrator only.', flags: MessageFlags.Ephemeral });
      }

      if (!verifyRoleOf(interaction.guild)) {
        return interaction.reply({
          content: 'No role named "' + VERIFY_ROLE_NAME + '" — create it first.',
          flags: MessageFlags.Ephemeral,
        });
      }

      await interaction.channel.send(verifyPanelPayload());
      return interaction.reply({ content: 'panel posted.', flags: MessageFlags.Ephemeral });
    }

    if (interaction.isChatInputCommand() && interaction.commandName === 'members') {
      const all = await fetchMembersSafe(interaction.guild);
      const bots = all.filter((m) => m.user.bot).size;
      return interaction.reply(
        '**' + all.size + '** members — ' + (all.size - bots) + ' humans, ' + bots + ' bots.',
      );
    }

    if (interaction.isChatInputCommand() && interaction.commandName === 'talk') {
      if (!ownerId || interaction.user.id !== ownerId) {
        return interaction.reply({ content: 'That one is private.', flags: MessageFlags.Ephemeral });
      }

      const message = interaction.options.getString('message', true).slice(0, 1900);

      const now = Date.now();
      const last = talkCooldown.get(interaction.user.id) || 0;
      if (now - last < 1500) {
        return interaction.reply({ content: 'slow down.', flags: MessageFlags.Ephemeral });
      }
      talkCooldown.set(interaction.user.id, now);

      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      try {
        await interaction.channel.send({
          content: message,
          allowedMentions: { parse: [] },
        });
      } catch (error) {
        console.error('[bot] /talk send failed:', error.message);
        return interaction.editReply('could not send that here.');
      }

      return interaction.editReply('sent.');
    }

    if (interaction.isButton() && interaction.customId === 'ticket:close') {
      const canClose =
        (ownerId && interaction.user.id === ownerId) ||
        hasTicketStaffRole(interaction.member) ||
        (interaction.member && interaction.member.permissions.has(PermissionsBitField.Flags.ManageChannels)) ||
        (interaction.member && interaction.member.permissions.has(PermissionsBitField.Flags.Administrator));

      if (!canClose) {
        return interaction.reply({
          content: 'Only staff can close this ticket.',
          flags: MessageFlags.Ephemeral,
        });
      }

      await interaction.reply({ content: 'Closing ticket…', flags: MessageFlags.Ephemeral });

      const channel = interaction.channel;
      setTimeout(() => {
        channel.delete('ticket closed by ' + interaction.user.tag).catch(() => {});
      }, 1200);

      return;
    }

    if (interaction.isStringSelectMenu() && interaction.customId === 'ticket:open') {
      const labels = {
        general: 'General Questions',
        verify: 'Verify Issues',
        reverse: 'Requests For Reverse Engineering',
        boost: 'Boost & Pay Requests',
      };

      const value = interaction.values[0];
      const label = labels[value] || 'Support';

      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      const guild = interaction.guild;
      const parentId = interaction.channel && interaction.channel.parentId;

      let channel;
      try {
        channel = await guild.channels.create({
          name: 'ticket-' + interaction.user.username.slice(0, 20),
          type: ChannelType.GuildText,
          parent: parentId || null,
          topic: label + ' — opened by ' + interaction.user.tag,
          permissionOverwrites: [
            { id: guild.roles.everyone.id, deny: ['ViewChannel'] },
            {
              id: interaction.user.id,
              allow: ['ViewChannel', 'SendMessages', 'ReadMessageHistory', 'AttachFiles'],
            },
            {
              id: client.user.id,
              allow: ['ViewChannel', 'SendMessages', 'ReadMessageHistory', 'ManageChannels'],
            },
            ...ticketStaffOverwrites(),
            ...(ownerId
              ? [{
                  id: ownerId,
                  allow: ['ViewChannel', 'SendMessages', 'ReadMessageHistory', 'ManageChannels'],
                }]
              : []),
          ],
        });
      } catch (error) {
        console.error('[bot] ticket create failed:', error.message);
        return interaction.editReply('could not open a ticket — check my Manage Channels permission.');
      }

      await channel
        .send({
          content: '<@' + interaction.user.id + '>',
          embeds: [
            new EmbedBuilder()
              .setColor(0x8b7dff)
              .setTitle(label)
              .setDescription(
                'Thanks — a member of staff will be with you shortly.\n\n' +
                'Describe the issue in detail, screenshots help.',
              )
              .setFooter({ text: 'Opened by ' + interaction.user.tag })
              .setTimestamp(),
          ],
          components: [
            new ActionRowBuilder().addComponents(
              new ButtonBuilder()
                .setCustomId('ticket:close')
                .setLabel('Close ticket')
                .setStyle(ButtonStyle.Danger),
            ),
          ],
        })
        .catch(() => {});

      return interaction.editReply('ticket opened: <#' + channel.id + '>');
    }

    if (interaction.isButton() && interaction.customId === 'apply:start') {
      console.log('[bot] apply start from ' + interaction.user.tag + ' (' + interaction.user.id + ')');
      await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});
      const result = await openApplicationDm(interaction.user, interaction.member);
      console.log('[bot] apply start result: ' + result.message);
      return interaction.editReply(result.message).catch(() => {});
    }

    if (interaction.isChatInputCommand() && interaction.commandName === 'apply') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const result = await openApplicationDm(interaction.user, interaction.member);
      console.log('[bot] apply command result: ' + result.message);
      return interaction.editReply(result.message);
    }

    if (interaction.isButton() && interaction.customId.startsWith('apply:')) {
      const parts = interaction.customId.split(':');
      const action = parts[1];
      const userId = parts[2];

      const allowed =
        (ownerId && interaction.user.id === ownerId) ||
        (interaction.member && interaction.member.permissions.has(PermissionsBitField.Flags.ManageChannels)) ||
        (interaction.member && interaction.member.permissions.has(PermissionsBitField.Flags.Administrator));

      if (!allowed) {
        return interaction.reply({ content: 'Staff only.', flags: MessageFlags.Ephemeral });
      }

      if (action === 'accept' || action === 'reject') {
        return decideApplication(interaction, userId, action);
      }

      if (action === 'accept-reason' || action === 'reject-reason') {
        const decision = action === 'accept-reason' ? 'accept' : 'reject';
        const modal = new ModalBuilder()
          .setCustomId('applymodal:' + decision + ':' + userId)
          .setTitle(decision === 'accept' ? 'Accept with reason' : 'Reject with reason');

        modal.addComponents(
          new ActionRowBuilder().addComponents(
            new TextInputBuilder()
              .setCustomId('reason')
              .setLabel('Reason')
              .setStyle(TextInputStyle.Paragraph)
              .setRequired(true)
              .setMaxLength(500),
          ),
        );

        return interaction.showModal(modal);
      }

      if (action === 'ticket') {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const guild = interaction.guild;
        const member = await guild.members.fetch(userId).catch(() => null);
        const user = member ? member.user : await client.users.fetch(userId).catch(() => null);

        if (!user) return interaction.editReply('Could not find that applicant.');

        const channel = await guild.channels
          .create({
            name: 'app-' + String(user.username).slice(0, 20),
            type: ChannelType.GuildText,
            parent: interaction.channel.parentId || null,
            topic: 'Staff application ticket — ' + user.tag,
            permissionOverwrites: [
              { id: guild.roles.everyone.id, deny: ['ViewChannel'] },
              { id: user.id, allow: ['ViewChannel', 'SendMessages', 'ReadMessageHistory'] },
              { id: client.user.id, allow: ['ViewChannel', 'SendMessages', 'ReadMessageHistory', 'ManageChannels'] },
              ...ticketStaffOverwrites(),
              ...(ownerId ? [{ id: ownerId, allow: ['ViewChannel', 'SendMessages', 'ReadMessageHistory', 'ManageChannels'] }] : []),
            ],
          })
          .catch(() => null);

        if (!channel) return interaction.editReply('Could not create a ticket channel.');

        await channel
          .send({
            content: '<@' + user.id + '>',
            embeds: [
              new EmbedBuilder()
                .setColor(0x000000)
                .setTitle('Application ticket')
                .setDescription('Staff opened a ticket about your staff application. Talk to them here.')
                .setFooter({ text: 'Opened by ' + interaction.user.tag })
                .setTimestamp(),
            ],
            components: [
              new ActionRowBuilder().addComponents(
                new ButtonBuilder()
                  .setCustomId('ticket:close')
                  .setLabel('Close ticket')
                  .setStyle(ButtonStyle.Danger),
              ),
            ],
          })
          .catch(() => {});

        return interaction.editReply('Ticket opened: <#' + channel.id + '>');
      }

      return;
    }

    if (interaction.isModalSubmit() && interaction.customId.startsWith('applymodal:')) {
      const parts = interaction.customId.split(':');
      const reason = interaction.fields.getTextInputValue('reason');
      return decideApplication(interaction, parts[2], parts[1], reason);
    }

    if (interaction.isButton() && interaction.customId.startsWith('staff:')) {
      if (!canUsePanel(interaction.member)) {
        return interaction.reply({ content: 'This panel is private.', flags: MessageFlags.Ephemeral });
      }

      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      if (interaction.customId === 'staff:generate') {
        const now = Date.now();
        const last = cooldowns.get(interaction.user.id) || 0;
        if (now - last < COOLDOWN_MS) {
          return interaction.editReply('Wait ' + Math.ceil((COOLDOWN_MS - (now - last)) / 1000) + 's before another key.');
        }

        let data;
        try {
          data = await api('/api/bot/key', {
            method: 'POST',
            body: { discordId: interaction.user.id, username: interaction.user.username },
          });
        } catch (error) {
          if (error.status === 409 && error.data && error.data.expiresAt) {
            const expiresUnix = Math.floor(new Date(error.data.expiresAt).getTime() / 1000);
            return interaction.editReply(
              'You already have an active key, expiring <t:' + expiresUnix + ':R>. Use it, or press **Revoke key** first.',
            );
          }
          throw error;
        }
        cooldowns.set(interaction.user.id, now);

        const expiresUnix = Math.floor(new Date(data.expiresAt).getTime() / 1000);
        const embed = new EmbedBuilder()
          .setColor(0x2b2d31)
          .setTitle('Your staff key')
          .setDescription(TICK + data.key + TICK)
          .addFields(
            { name: 'Expires', value: '<t:' + expiresUnix + ':R>', inline: true },
            { name: 'Uses', value: 'One', inline: true },
          )
          .setFooter({
            text: data.replacedPreviousKey
              ? 'Your old key is dead. This one is deleted on first sign-in'
              : 'Only you can see this. It is deleted on first sign-in',
          });

        return interaction.editReply({ embeds: [embed] });
      }

      if (interaction.customId === 'staff:revoke') {
        const data = await api('/api/bot/revoke', {
          method: 'POST',
          body: { discordId: interaction.user.id },
        });
        return interaction.editReply(
          data.revoked ? 'Your key has been revoked.' : 'You have no unused key to revoke.',
        );
      }
    }
  } catch (error) {
    console.error('[bot] interaction failed:', error);
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply(errorText(error)).catch(() => {});
    }
  }
});

client.on('error', (error) => console.error('[bot] gateway error:', error));
process.on('unhandledRejection', (error) => console.error('[bot] unhandled rejection:', error));

const [major, minor] = String(discordVersion).split('.').map(Number);
client.once(major > 14 || (major === 14 && minor >= 22) ? 'clientReady' : 'ready', onReady);

// The portal wipes privileged-intent flags whenever settings are saved.
// Re-assert them on every boot so prefix commands keep working.
const INTENT_BITS = (1 << 15) + (1 << 19);

const ensureIntents = async () => {
  try {
    const res = await fetch('https://discord.com/api/v10/applications/@me', {
      headers: { Authorization: 'Bot ' + TOKEN },
    });
    if (!res.ok) return;

    const app = await res.json();
    if ((app.flags & INTENT_BITS) === INTENT_BITS) return;

    await fetch('https://discord.com/api/v10/applications/@me', {
      method: 'PATCH',
      headers: {
        Authorization: 'Bot ' + TOKEN,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ flags: app.flags | INTENT_BITS }),
    });

    console.log('[bot] re-enabled privileged intents');
  } catch { /* ignore */ }
};

(async () => {
  await discoverApi();
  await ensureIntents();

  if (process.env.PORT) {
  try {
    const http = require('http');
    http
      .createServer((req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('legacy bot: ' + (client.isReady() ? 'online' : 'starting'));
      })
      .listen(Number(process.env.PORT), '0.0.0.0', () => {
        console.log('[bot] health server on :' + process.env.PORT);
      });
  } catch (error) {
    console.error('[bot] health server failed:', error.message);
  }
}

client.login(TOKEN).catch((error) => {
    const message = String(error && error.message ? error.message : error);
    console.error('[bot] login failed: ' + message);

    if (message.toLowerCase().includes('disallowed')) {
      console.error('[bot] privileged intent disabled in the portal — retrying without prefix commands');
      try {
        const { spawn } = require('child_process');
        spawn(process.execPath, [__filename], {
          cwd: __dirname,
          env: { ...process.env, PREFIX_COMMANDS: 'false' },
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
        }).unref();
      } catch { /* ignore */ }
    }

    process.exit(1);
  });
})();
