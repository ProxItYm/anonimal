const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  Client,
  GatewayIntentBits,
  REST,
  Routes,
  SlashCommandBuilder,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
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

const TOKEN = process.env.DISCORD_TOKEN || readTokenFile() || '';
const CLIENT_ID = process.env.CLIENT_ID || '';
const GUILD_ID = process.env.GUILD_ID || '';
const API_URL = (process.env.API_URL || 'http://localhost:3000').replace(/\/+$/, '');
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
  console.error('[bot] DISCORD_TOKEN, CLIENT_ID and BOT_SECRET must be set in .env');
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

const api = async (pathname, { method = 'GET', body } = {}) => {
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

const errorText = (error) => {
  if (error.status === 401) return 'The bot secret does not match the panel. Check BOT_SECRET.';
  if (error.status === 503) return 'The panel has no bot secret configured. Add one to config.json.';
  if (error.name === 'TimeoutError') return 'The panel did not respond. Is it running?';
  return 'Request failed: ' + error.message;
};

/* ---------- access ---------- */

// Owner only. Nobody else can mint a key, regardless of role or channel access.
const canUsePanel = (member) => Boolean(member && member.roles && ownerId && member.id === ownerId);

/* ---------- talk ---------- */

const AI_KEY = process.env.AI_API_KEY || '';
const AI_BASE = (process.env.AI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
const AI_MODEL = process.env.AI_MODEL || 'gpt-4o-mini';
const talkCooldown = new Map();

const pick = (list) => list[Math.floor(Math.random() * list.length)];

const TALK = {
  hello: [
    'yo. what are we doing today',
    'hey. bench is open, mouth is too',
    'oi. talk to me',
    'sup. say something interesting',
  ],
  who: [
    'i am Anonimal — the part of the internet that does not ask for your email',
    'a voice in your server that does not need a reason',
    'just a bot with opinions and nowhere else to be',
  ],
  how: [
    'running clean. nobody has broken me today, which is suspicious',
    'fine. slightly feral. the usual',
    'good enough to answer this, which is the bar',
  ],
  thanks: [
    'any time. literally, i live here',
    'noted. do not make it weird',
    'you are welcome, i guess',
  ],
  bye: [
    'later. do not download anything stupid',
    'go on then. i will be here',
    'bye. close the door on your way out',
  ],
  generic: [
    'that is a thought. i respect it',
    'i hear you. no notes',
    'bold of you to say that to a bot with no consequences',
    'say more, i am listening',
    'noted, filed, ignored affectionately',
    'that is either profound or nothing. i will allow both',
    'hm. real',
    'you are talking to a program and it is working. wild',
    'i would argue but you are doing fine on your own',
    'sounds like a you problem with a me solution',
  ],
};

const talkReply = (text) => {
  const t = String(text || '').toLowerCase();
  if (/^(hi|hey|hello|yo|sup|heya|hiya)\b/.test(t)) return pick(TALK.hello);
  if (t.includes('who are you') || t.includes('what are you')) return pick(TALK.who);
  if (t.includes('how are you') || t.includes('how you doing')) return pick(TALK.how);
  if (t.includes('thank')) return pick(TALK.thanks);
  if (/^(bye|cya|see ya|later|gn)\b/.test(t)) return pick(TALK.bye);
  return pick(TALK.generic);
};

const aiTalk = async (message) => {
  if (!AI_KEY) return talkReply(message);

  const res = await fetch(AI_BASE + '/chat/completions', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer ' + AI_KEY,
    },
    body: JSON.stringify({
      model: AI_MODEL,
      messages: [
        {
          role: 'system',
          content:
            'You are Anonimal, a dry, cheeky Discord bot in a reverse-engineering community. ' +
            'Keep replies to one or two short sentences. No emojis, no corporate tone, no disclaimers.',
        },
        { role: 'user', content: message },
      ],
      max_tokens: 120,
      temperature: 0.9,
    }),
    signal: AbortSignal.timeout(15000),
  });

  if (!res.ok) return talkReply(message);
  const data = await res.json().catch(() => ({}));
  const reply = data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  return reply ? reply.trim().slice(0, 900) : talkReply(message);
};

/* ---------- panel message ---------- */

const panelPayload = () => {
  const embed = new EmbedBuilder()
    .setColor(0x2b2d31)
    .setTitle('Anonimal panel')
    .setDescription('One-time access keys for the Anonimal console.')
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

const talkCommand = new SlashCommandBuilder()
  .setName('talk')
  .setDescription('Just talk')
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

const client = new Client({ intents: [GatewayIntentBits.Guilds] });

const rest = new REST({ version: '10' }).setToken(TOKEN);
const commandBody = () => [panelCommand.toJSON(), talkCommand.toJSON()];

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

client.on('interactionCreate', async (interaction) => {
  try {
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

    if (interaction.isChatInputCommand() && interaction.commandName === 'talk') {
      const message = interaction.options.getString('message', true);

      const now = Date.now();
      const last = talkCooldown.get(interaction.user.id) || 0;
      if (now - last < 4000) {
        return interaction.reply({ content: 'give it a second.', flags: MessageFlags.Ephemeral });
      }
      talkCooldown.set(interaction.user.id, now);

      await interaction.deferReply();
      let reply;
      try {
        reply = await aiTalk(message);
      } catch {
        reply = talkReply(message);
      }
      return interaction.editReply(reply.slice(0, 1900));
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

client.login(TOKEN);
