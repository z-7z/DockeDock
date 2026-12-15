'use strict';

/**
 * DockeDock giveaways (v1.9).
 *
 * `.giveaway` (Manage Server) opens a small panel: a **channel picker**
 * (Discord's own channel select, restricted to text and announcement
 * channels), a **Create Giveaway** button and a **Cancel** button. The button
 * opens a modal asking for:
 *
 *   1. Prize
 *   2. Duration (30s – 30d)
 *   3. Winners (1 – 20)
 *   4. Channel (optional — the picker is used when left empty)
 *
 * The giveaway card is posted in the channel with a grey **Enter Giveaway**
 * button that toggles the clicking member's entry. The card message is always
 * edited with the fresh entry count, so every member sees the current number.
 *
 * Entries live in SQLite (`giveaways` + `giveaway_entries`). A watcher runs
 * every 15 seconds (and once shortly after startup) and ends every giveaway
 * whose time ran out: it re-checks eligibility (role still held, account age,
 * member still present), picks random winners, edits the card to the ended
 * state and writes a moderation-log entry.
 */

const {
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  PermissionFlagsBits,
  ChannelType,
  ChannelSelectMenuBuilder,
} = require('discord.js');
const { createLogger } = require('../utils/logger');
const { UserError, friendlyDiscordError } = require('../utils/errors');
const {
  card,
  escapeText,
  kvLines,
  payloadFromCard,
  actionRow,
  button,
  thinkingCard,
} = require('../utils/ui');
const { icon } = require('../utils/icons');
const { ackComponent, finishReply, sendEphemeral } = require('../utils/interact');
const { registerNamespace } = require('./interactions');
const { logEvent, kvBlock, userLine } = require('./modlog');
const { parseDuration, formatDuration } = require('../utils/parse');
const {
  createGiveaway,
  getGiveaway,
  updateGiveaway,
  listAllActiveGiveaways,
  addGiveawayEntry,
  removeGiveawayEntry,
  hasGiveawayEntry,
  listGiveawayEntries,
  countGiveawayEntries,
} = require('../utils/db');
const { fullTimestamp, relativeTimestamp } = require('../utils/time');

const log = createLogger('Giveaway');

const WATCHER_INTERVAL_MS = 15 * 1000;
const MIN_DURATION_SECONDS = 30;
const MAX_DURATION_SECONDS = 30 * 24 * 60 * 60; // 30 days
const MAX_WINNERS = 20;
const MAX_PRIZE_LENGTH = 150;

let watcherTimer = null;

// ------------------------------------------------------------------ render

/** Human line describing the entry requirements of a giveaway. */
function requirementLine(record) {
  const parts = [];
  if (record.required_role) parts.push(`Role <@&${record.required_role}>`);
  if (record.required_days) parts.push(`Account age ${record.required_days} day(s)`);
  return parts.length ? parts.join(' • ') : 'None';
}

/** Text-display blocks shared by the active and ended giveaway cards. */
function giveawayBlocks(record, entries, ended) {
  const blocks = [
    kvLines([
      ['Prize', `**${escapeText(record.prize, MAX_PRIZE_LENGTH)}**`],
      ['Hosted By', record.host_id ? `<@${record.host_id}>` : 'Unknown'],
      ['Winners', `${record.winners}`],
      ['Entries', `${entries}`],
      [
        'Ends',
        ended
          ? fullTimestamp(record.ended_at || record.ends_at)
          : `${fullTimestamp(record.ends_at)} (${relativeTimestamp(record.ends_at)})`,
      ],
      ['Requirements', requirementLine(record)],
    ]),
  ];
  if (ended) {
    const winners = Array.isArray(record.winner_ids) ? record.winner_ids : [];
    blocks.push(
      winners.length
        ? `**Winners**\n${winners.map(id => `<@${id}>`).join(', ')}`
        : '**Winners**\nNo valid entries — the giveaway ended without winners.',
    );
  }
  return blocks.join('\n\n');
}

/**
 * Public giveaway card. Active giveaways show a grey **Enter Giveaway**
 * button bound to the saved giveaway id; ended ones show the winners and no
 * button at all.
 */
function buildGiveawayCard(record, options = {}) {
  const gid = record?.guild_id || options.guildId || null;
  const ended = record.status !== 'active';
  const entries = typeof options.entryCount === 'number'
    ? options.entryCount
    : countGiveawayEntries(record.id);
  const blocks = [giveawayBlocks(record, entries, ended)];

  if (ended) {
    if (options.notice) blocks.push(`-# ${options.notice}`);
  } else {
    blocks.push(
      options.notice
        ? `> ${options.notice}`
        : '> Press **Enter Giveaway** to join or leave. Your entry is saved automatically.',
    );
  }

  const rows = ended
    ? []
    : [
      actionRow(
        button({
          id: `giveaway:enter:${record.id}`,
          label: 'Enter Giveaway',
        }),
      ),
    ];

  return card({
    type: ended ? 'neutral' : 'info',
    title: ended ? 'Docke Giveaway Ended' : 'Docke Giveaway',
    icon: ended ? 'fun' : 'megaphone',
    iconGuild: gid,
    blocks,
    rows,
    timestamp: true,
  });
}

/**
 * The creation panel: channel picker (Discord channel select) + **Create
 * Giveaway** + **Cancel**. The selected channel id travels in the custom ids
 * as a short token so no session memory is needed.
 */
function buildCreatePanel(guild, channelId, notice) {
  const gid = guild?.id || null;
  const fun = icon('fun', gid);
  const gear = icon('gear', gid);
  const token = channelId || 'none';
  const picker = new ChannelSelectMenuBuilder()
    .setCustomId(`giveaway:panel:${token}`)
    .setPlaceholder('Choose the giveaway channel')
    .setChannelTypes([ChannelType.GuildText, ChannelType.GuildAnnouncement])
    .setMinValues(1)
    .setMaxValues(1);
  if (channelId) picker.setDefaultChannels([channelId]);

  return card({
    type: 'info',
    title: 'Docke Giveaway',
    icon: 'fun',
    iconGuild: gid,
    blocks: [
      notice
        ? `> ${notice}`
        : `> ${fun ? `${fun} ` : ''}Pick the channel for the giveaway, then press **Create Giveaway**.`,
      kvLines([
        ['Channel', channelId ? `<#${channelId}>` : 'Not selected (a modal field is used)'],
        ['Flow', 'A modal asks for the prize, duration and winners'],
        ['Permissions', 'Manage Server required'],
      ]),
      `${gear ? `${gear} ` : ''}Entries are saved automatically and winners are drawn when the time ends.`,
    ],
    rows: [
      actionRow(picker),
      actionRow(
        button({ id: `giveaway:open:${token}`, label: 'Create Giveaway' }),
        button({ id: `giveaway:cancel:${token}`, label: 'Cancel' }),
      ),
    ],
    timestamp: true,
  });
}

function buildPrizeModal(channelId) {
  const token = channelId || 'none';
  const modal = new ModalBuilder()
    .setCustomId(`giveaway:modal:${token}`)
    .setTitle('Docke Giveaway — Create');

  const prize = new TextInputBuilder()
    .setCustomId('giveaway_prize')
    .setLabel('Prize')
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(MAX_PRIZE_LENGTH)
    .setPlaceholder('Nitro Classic');
  const duration = new TextInputBuilder()
    .setCustomId('giveaway_duration')
    .setLabel('Duration · 10m, 2h, 1d (30s-30d)')
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(16)
    .setPlaceholder('1h');
  const winners = new TextInputBuilder()
    .setCustomId('giveaway_winners')
    .setLabel('Winners (1-20)')
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(2)
    .setPlaceholder('1');
  const channel = new TextInputBuilder()
    .setCustomId('giveaway_channel')
    .setLabel('Channel ID (optional)')
    .setStyle(TextInputStyle.Short)
    .setRequired(false)
    .setMaxLength(25)
    .setPlaceholder('Leave empty to use the picked channel');

  modal.addComponents(actionRow(prize), actionRow(duration), actionRow(winners), actionRow(channel));
  return modal;
}

// --------------------------------------------------------------- validation

/**
 * Validate the modal values shared by the panel flow. Returns
 * `{ prize, durationSeconds, winners, channelId }` or throws a UserError.
 */
function parseGiveawayInput({ prize, duration, winners, channelId }) {
  const cleanPrize = String(prize || '').replace(/\s+/g, ' ').trim();
  if (!cleanPrize) throw new UserError('Give the giveaway a prize.');
  if (cleanPrize.length > MAX_PRIZE_LENGTH) {
    throw new UserError(`The prize can be at most ${MAX_PRIZE_LENGTH} characters long.`);
  }
  const seconds = parseDuration(duration);
  if (seconds === null || seconds < MIN_DURATION_SECONDS || seconds > MAX_DURATION_SECONDS) {
    throw new UserError('Enter a duration between **30 seconds** and **30 days**, for example `10m`, `2h` or `1d`.');
  }
  let winnerCount = Number.parseInt(String(winners ?? '').trim(), 10);
  if (!Number.isFinite(winnerCount)) winnerCount = 1;
  if (winnerCount < 1 || winnerCount > MAX_WINNERS) {
    throw new UserError(`Choose between **1** and **${MAX_WINNERS}** winners.`);
  }
  return {
    prize: cleanPrize,
    durationSeconds: seconds,
    winners: winnerCount,
    channelId: channelId || null,
  };
}

/** Resolve the target channel from the modal textbox or the fallback channel. */
async function resolveGiveawayChannel(guild, rawChannelId, fallbackChannel) {
  const cleaned = String(rawChannelId || '').replace(/\D+/g, '');
  if (!cleaned) return fallbackChannel || null;
  let channel = guild?.channels?.cache?.get?.(cleaned) || null;
  if (!channel && typeof guild?.channels?.fetch === 'function') {
    try {
      channel = await guild.channels.fetch(cleaned);
    } catch {
      channel = null;
    }
  }
  return channel || null;
}

/** True when `channelId` points at a text-capable channel of the guild. */
function isUsableChannel(channel) {
  if (!channel) return false;
  if (typeof channel.isTextBased === 'function') return channel.isTextBased();
  return channel.type === ChannelType.GuildText || channel.type === ChannelType.GuildAnnouncement;
}

// --------------------------------------------------------------- creation

/**
 * Create the giveaway, post its card and start the countdown. The card is
 * sent first so the stored record carries the message id (needed for the
 * final edit when the giveaway ends); it is edited once more to bind the
 * **Enter Giveaway** button to the real database id.
 */
async function createAndPostGiveaway({
  guild,
  channel,
  host,
  prize,
  durationSeconds,
  winners,
  requiredRole = null,
  requiredDays = 0,
}) {
  if (!isUsableChannel(channel)) {
    throw new UserError('Giveaways can only be posted in a regular text channel.');
  }
  const me = guild?.members?.me;
  if (me && typeof channel.permissionsFor === 'function') {
    const perms = channel.permissionsFor(me);
    if (perms && typeof perms.has === 'function') {
      const allowed = perms.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages]);
      if (!allowed) {
        throw new UserError(`I cannot post in <#${channel.id}>. Check my **View Channel** and **Send Messages** permissions there.`);
      }
    }
  }

  const endsAt = Date.now() + durationSeconds * 1000;
  const draft = {
    id: 'pending',
    guild_id: guild.id,
    channel_id: channel.id,
    message_id: null,
    host_id: host?.id || null,
    prize,
    winners,
    ends_at: endsAt,
    required_role: requiredRole || null,
    required_days: requiredDays || 0,
    status: 'active',
    winner_ids: [],
  };
  let posted;
  try {
    posted = await channel.send(payloadFromCard(buildGiveawayCard(draft, { entryCount: 0, guildId: guild.id })));
  } catch (error) {
    throw new UserError(`The giveaway could not be posted in <#${channel.id}>: ${friendlyDiscordError(error)}`);
  }

  const record = createGiveaway(guild.id, {
    channelId: channel.id,
    messageId: posted?.id || null,
    hostId: host?.id || null,
    prize,
    winners,
    endsAt,
    requiredRole: requiredRole || null,
    requiredDays: requiredDays || 0,
  });
  if (!record) {
    // Without a database record the giveaway could never end: remove the card.
    try {
      await posted?.delete?.();
    } catch {
      // ignore
    }
    throw new UserError('The giveaway could not be saved. Nothing was posted.');
  }

  if (posted && typeof posted.edit === 'function') {
    try {
      await posted.edit(payloadFromCard(buildGiveawayCard(record, { entryCount: 0 })));
    } catch (error) {
      log.debug('Could not bind the giveaway button to the saved id', error);
    }
  }

  await logEvent(guild, {
    type: 'info',
    title: 'Started Giveaway',
    blocks: [
      kvBlock([
        ['Giveaway ID', `\`${record.id}\``],
        ['Prize', escapeText(prize, MAX_PRIZE_LENGTH)],
        ['Channel', `<#${channel.id}>`],
        ['Winners', `${winners}`],
        ['Ends', fullTimestamp(endsAt)],
        ['Hosted By', userLine(host)],
      ]),
    ],
    dedupeKey: `giveaway-start:${record.id}`,
  });

  return record;
}

// ------------------------------------------------------------------ ending

/**
 * Returns a human reason when `member` may not enter the giveaway, or null
 * when the member is eligible.
 */
function eligibilityProblem(record, member) {
  if (!member) return 'I could not read your member data.';
  if (record.required_role && !member.roles?.cache?.has?.(record.required_role)) {
    return `You need the <@&${record.required_role}> role to enter.`;
  }
  if (record.required_days) {
    const user = member.user || {};
    const createdAt = user.createdTimestamp
      || (user.createdAt ? new Date(user.createdAt).getTime() : 0);
    if (createdAt) {
      const ageDays = (Date.now() - createdAt) / (24 * 60 * 60 * 1000);
      if (ageDays < record.required_days) {
        return `Your account must be at least **${record.required_days}** day(s) old to enter.`;
      }
    }
  }
  return null;
}

/** Random sample without replacement. */
function pickRandom(items, count) {
  const pool = [...items];
  const result = [];
  while (pool.length && result.length < count) {
    const index = Math.floor(Math.random() * pool.length);
    result.push(pool.splice(index, 1)[0]);
  }
  return result;
}

/** One-line summary used by `.giveaway list`. */
function plainGiveawayLine(record) {
  const entries = countGiveawayEntries(record.id);
  return `- **#${record.id}** — ${escapeText(record.prize, 100)} • ends ${relativeTimestamp(record.ends_at)} • ${entries} entr${entries === 1 ? 'y' : 'ies'} • <#${record.channel_id}>`;
}

/** Resolve the stored giveaway channel (cache first, then fetch). */
async function resolveGiveawayChannelById(guild, channelId) {
  if (!guild || !channelId) return null;
  let channel = guild.channels?.cache?.get?.(channelId) || null;
  if (!channel && typeof guild.channels?.fetch === 'function') {
    try {
      channel = await guild.channels.fetch(channelId);
    } catch {
      channel = null;
    }
  }
  return channel;
}

/**
 * End a giveaway: re-check every entry, pick winners, persist the result and
 * edit the card to its ended state. Returns the updated record.
 */
async function endGiveaway(client, record, options = {}) {
  if (!record || record.status !== 'active') return record;
  const guild = client?.guilds?.cache?.get?.(record.guild_id) || null;
  const entries = listGiveawayEntries(record.id) || [];

  let eligible = entries;
  if (guild) {
    const checked = [];
    for (const entry of entries) {
      let member = guild.members?.cache?.get?.(entry.user_id) || null;
      if (!member && typeof guild.members?.fetch === 'function') {
        try {
          // eslint-disable-next-line no-await-in-loop
          member = await guild.members.fetch(entry.user_id);
        } catch {
          member = null;
        }
      }
      if (!member) continue; // left the server
      if (eligibilityProblem(record, member)) continue;
      checked.push({ ...entry, member });
    }
    eligible = checked;
  }

  const winnerIds = pickRandom(eligible, record.winners).map(entry => entry.user_id);
  const endedAt = Date.now();
  const updated = updateGiveaway(record.id, {
    status: 'ended',
    ended_at: endedAt,
    winner_ids: winnerIds,
  }) || { ...record, status: 'ended', ended_at: endedAt, winner_ids: winnerIds };

  const channel = await resolveGiveawayChannelById(guild, updated.channel_id);
  if (channel && updated.message_id && typeof channel.messages?.fetch === 'function') {
    try {
      const message = await channel.messages.fetch(updated.message_id);
      if (message && typeof message.edit === 'function') {
        await message.edit(payloadFromCard(buildGiveawayCard(updated, { entryCount: entries.length })));
      }
    } catch (error) {
      log.debug('Could not edit the giveaway card when ending it', error);
    }
  }

  if (guild) {
    const winnerText = winnerIds.length ? winnerIds.map(id => `<@${id}>`).join(', ') : 'No valid entries';
    await logEvent(guild, {
      type: 'success',
      title: 'Ended Giveaway',
      blocks: [
        kvBlock([
          ['Giveaway ID', `\`${updated.id}\``],
          ['Prize', escapeText(updated.prize, MAX_PRIZE_LENGTH)],
          ['Channel', updated.channel_id ? `<#${updated.channel_id}>` : undefined],
          ['Entries', `${entries.length}`],
          ['Winners', winnerText],
          ['Ended By', options.actor ? userLine(options.actor) : 'DockeDock'],
        ]),
      ],
      dedupeKey: `giveaway-end:${updated.id}`,
    });
  }

  return updated;
}

/** End every giveaway whose time ran out. Safe to call often. */
async function processExpiredGiveaways(client) {
  if (!client) return [];
  const active = listAllActiveGiveaways() || [];
  const now = Date.now();
  const ended = [];
  for (const record of active) {
    if (Number(record.ends_at) > now) continue;
    try {
      // eslint-disable-next-line no-await-in-loop
      const updated = await endGiveaway(client, record, { manual: false });
      ended.push(updated);
    } catch (error) {
      log.warn('Could not end an expired giveaway', error);
    }
  }
  return ended;
}

function startGiveawayWatcher(client) {
  if (watcherTimer) clearInterval(watcherTimer);
  watcherTimer = setInterval(() => {
    processExpiredGiveaways(client).catch(error => log.warn('Giveaway watcher failed', error));
  }, WATCHER_INTERVAL_MS);
  if (typeof watcherTimer.unref === 'function') watcherTimer.unref();
  // Catch giveaways that should have ended while the bot was offline.
  const startup = setTimeout(() => {
    processExpiredGiveaways(client).catch(() => {});
  }, 6 * 1000);
  if (typeof startup.unref === 'function') startup.unref();
  return watcherTimer;
}

// ------------------------------------------------------------ interactions

function isManager(interaction) {
  try {
    if (interaction.memberPermissions?.has?.(PermissionFlagsBits.ManageGuild)) return true;
    if (interaction.memberPermissions?.has?.(PermissionFlagsBits.Administrator)) return true;
  } catch {
    // fall through to the member check
  }
  try {
    return Boolean(interaction.member?.permissions?.has?.(PermissionFlagsBits.ManageGuild));
  } catch {
    return false;
  }
}

function assertManager(interaction) {
  if (!isManager(interaction)) {
    throw new UserError('You need the **Manage Server** permission to create or manage giveaways.', { title: 'Docke Error' });
  }
  return true;
}

/** Non-throwing variant for the modal submit (which ACKs before answering). */
function checkManager(interaction) {
  return isManager(interaction);
}

/** Panel channel picker: redraw the panel with the chosen channel. */
async function handlePanelSelect(interaction, parts) {
  assertManager(interaction);
  void parts;
  const chosen = interaction.values?.[0] || null;
  const channel = await resolveGiveawayChannelById(interaction.guild, chosen);
  if (!channel) {
    const acknowledged = await ackComponent(interaction);
    await finishReply(
      interaction,
      buildCreatePanel(interaction.guild, null, 'That channel could not be found. Pick a text channel from the list.'),
      { acknowledged },
    );
    return;
  }
  const acknowledged = await ackComponent(interaction);
  await finishReply(
    interaction,
    buildCreatePanel(interaction.guild, channel.id, `Channel set to <#${channel.id}>. Press **Create Giveaway** to continue.`),
    { acknowledged },
  );
}

/** "Create Giveaway" button → open the modal (first response). */
async function handleOpenModal(interaction, parts) {
  assertManager(interaction);
  const token = Array.isArray(parts.rest) && parts.rest[0] ? parts.rest[0] : 'none';
  await interaction.showModal(buildPrizeModal(token === 'none' ? null : token));
}

/** "Cancel" button → disable the panel. */
async function handleCancel(interaction) {
  assertManager(interaction);
  const acknowledged = await ackComponent(interaction);
  await finishReply(
    interaction,
    card({
      type: 'neutral',
      title: 'Docke Giveaway',
      body: '> Giveaway creation cancelled. Nothing was posted.',
      timestamp: true,
    }),
    { acknowledged },
  );
}

/**
 * ACK a modal submit. Discord only accepts a message response (type 4) or a
 * deferred message response (type 5) for modals — never deferUpdate (type 6).
 * The `.say` flow proved the ephemeral thinking card is the reliable ACK:
 * reply immediately with a private "Docke Think.." card, paint the result over
 * it later with editReply.
 */
async function ackModal(interaction, commandName = 'giveaway') {
  try {
    await interaction.reply(payloadFromCard(thinkingCard(commandName, '.'), { ephemeral: true }));
    return true;
  } catch (error) {
    log.debug('giveaway thinking ACK failed; trying deferReply', error);
    try {
      await interaction.deferReply({ flags: 64 });
      return true;
    } catch (deferError) {
      log.debug('giveaway deferReply failed as well', deferError);
      return false;
    }
  }
}

/** Modal submit → ACK first, then create the giveaway, post the card, edit the ACK. */
async function handleCreateModal(interaction, parts) {
  const guild = interaction.guild;
  if (!checkManager(interaction)) {
    await sendEphemeral(
      interaction,
      card({
        type: 'error',
        title: 'Docke Error',
        body: '> You need the **Manage Server** permission to create or manage giveaways.',
        timestamp: true,
      }),
    );
    return;
  }
  if (!guild) {
    await sendEphemeral(
      interaction,
      card({ type: 'error', title: 'Docke Error', body: '> Giveaways can only be created inside a server.', timestamp: true }),
    );
    return;
  }
  const token = Array.isArray(parts.rest) && parts.rest[0] && parts.rest[0] !== 'none' ? parts.rest[0] : null;

  const acknowledged = await ackModal(interaction, 'giveaway');
  const replyCard = async built => {
    if (acknowledged) {
      try {
        await interaction.editReply(payloadFromCard(built));
        return true;
      } catch (error) {
        log.debug('giveaway editReply failed; falling back', error);
      }
    }
    return finishReply(interaction, built, { acknowledged: false });
  };

  try {
    const input = parseGiveawayInput({
      prize: interaction.fields?.getTextInputValue?.('giveaway_prize') ?? '',
      duration: interaction.fields?.getTextInputValue?.('giveaway_duration') ?? '',
      winners: interaction.fields?.getTextInputValue?.('giveaway_winners') ?? '1',
      channelId: interaction.fields?.getTextInputValue?.('giveaway_channel') ?? '',
    });
    const picked = token ? await resolveGiveawayChannelById(guild, token) : null;
    const fallbackChannel = picked || interaction.channel || null;
    const channel = await resolveGiveawayChannel(guild, input.channelId, fallbackChannel);
    if (!channel) throw new UserError('That channel could not be found. Check the channel ID and try again.');

    const record = await createAndPostGiveaway({
      guild,
      channel,
      host: interaction.user,
      prize: input.prize,
      durationSeconds: input.durationSeconds,
      winners: input.winners,
    });

    const safe = icon('safe', guild.id);
    await replyCard(
      card({
        type: 'success',
        title: 'Docke Created Giveaway',
        icon: 'fun',
        iconGuild: guild.id,
        body: `> ${safe ? `${safe} ` : ''}The giveaway **${escapeText(record.prize, MAX_PRIZE_LENGTH)}** was posted in <#${channel.id}>.`,
        blocks: [
          kvLines([
            ['Giveaway ID', `\`${record.id}\``],
            ['Winners', `${record.winners}`],
            ['Duration', formatDuration(input.durationSeconds)],
            ['Ends', `${fullTimestamp(record.ends_at)} (${relativeTimestamp(record.ends_at)})`],
          ]),
        ],
        timestamp: true,
      }),
    );
  } catch (error) {
    const isUser = error instanceof UserError;
    if (!isUser) log.error('Giveaway creation failed', error);
    await replyCard(
      card({
        type: 'error',
        title: 'Docke Error',
        body: `> ${isUser ? error.message : friendlyDiscordError(error)}`,
        timestamp: true,
      }),
    );
  }
}

/** "Enter Giveaway" button: toggle the clicking member's entry. */
async function handleEnter(interaction, parts) {
  const giveawayId = Number.parseInt(Array.isArray(parts.rest) ? parts.rest[0] : '', 10);
  if (!Number.isFinite(giveawayId)) {
    throw new UserError('This giveaway button is invalid. Ask staff to post the giveaway again.');
  }
  const record = getGiveaway(giveawayId);
  if (!record || record.guild_id !== interaction.guildId) {
    throw new UserError('This giveaway no longer exists.', { title: 'Docke Error' });
  }
  if (record.status !== 'active') {
    await sendEphemeral(
      interaction,
      card({
        type: 'info',
        title: 'Docke Giveaway Ended',
        body: '> This giveaway has already ended, so entries are closed.',
        timestamp: true,
      }),
    );
    return;
  }
  if (Date.now() >= Number(record.ends_at)) {
    await sendEphemeral(
      interaction,
      card({
        type: 'info',
        title: 'Docke Giveaway Ended',
        body: '> The giveaway time is up. Entries are closed while the winners are drawn.',
        timestamp: true,
      }),
    );
    return;
  }

  const member = interaction.member || null;
  if (member?.user?.bot) {
    await sendEphemeral(
      interaction,
      card({ type: 'warning', title: 'Docke Warning', body: '> Bots cannot enter giveaways.', timestamp: true }),
    );
    return;
  }

  const problem = eligibilityProblem(record, member);
  if (problem) {
    await sendEphemeral(
      interaction,
      card({ type: 'warning', title: 'Docke Warning', body: `> ${problem}`, timestamp: true }),
    );
    return;
  }

  const userId = interaction.user?.id || member?.id;
  if (!userId) {
    throw new UserError('I could not identify you, so the entry was not saved.');
  }
  const alreadyIn = hasGiveawayEntry(record.id, userId);
  if (alreadyIn) removeGiveawayEntry(record.id, userId);
  else addGiveawayEntry(record.id, userId, interaction.user?.username);

  const count = countGiveawayEntries(record.id);
  const acknowledged = await ackComponent(interaction);
  await finishReply(
    interaction,
    buildGiveawayCard(record, {
      entryCount: count,
      notice: alreadyIn
        ? `You left the giveaway. **${count}** entr${count === 1 ? 'y' : 'ies'} now.`
        : `You joined the giveaway. **${count}** entr${count === 1 ? 'y' : 'ies'} now.`,
    }),
    { acknowledged },
  );
}

registerNamespace('giveaway', {
  button: async (interaction, parts) => {
    const action = typeof parts === 'string' ? parts : parts.action;
    if (action === 'enter') return handleEnter(interaction, parts);
    if (action === 'open') return handleOpenModal(interaction, parts);
    if (action === 'cancel') return handleCancel(interaction, parts);
    throw new UserError('Unknown giveaway action.');
  },
  select: (interaction, parts) => handlePanelSelect(interaction, parts),
  // Modal submits answer through the ACK card inside handleCreateModal, so
  // permission failures are reported there instead of thrown to the router.
  modal: (interaction, parts) => handleCreateModal(interaction, parts),
});

// -------------------------------------------------------------- command entry

/**
 * Open the interactive giveaway panel. `channel` is optional: when the
 * command was used with `#channel` the picker starts on that channel.
 */
async function startGiveawayPanel(ctx, channel) {
  return ctx.reply(buildCreatePanel(ctx.guild, channel?.id || null, null));
}

module.exports = {
  WATCHER_INTERVAL_MS,
  MIN_DURATION_SECONDS,
  MAX_DURATION_SECONDS,
  MAX_WINNERS,
  buildGiveawayCard,
  buildCreatePanel,
  buildPrizeModal,
  parseGiveawayInput,
  resolveGiveawayChannel,
  isUsableChannel,
  createAndPostGiveaway,
  eligibilityProblem,
  pickRandom,
  plainGiveawayLine,
  endGiveaway,
  processExpiredGiveaways,
  startGiveawayWatcher,
  startGiveawayPanel,
  _internal: {
    handleEnter,
    handleOpenModal,
    handleCancel,
    handleCreateModal,
    handlePanelSelect,
    isManager,
  },
};
