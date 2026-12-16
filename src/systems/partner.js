'use strict';

/**
 * DockeDock partnerships (`.partner`, v2.0) — bot-owner only.
 *
 * The DockeDock project is open source and lives on GitHub; the owner's own
 * Discord server is not public. A partnership therefore means: the bot joins
 * a partner server, creates a partnership room there, and posts a branded
 * partnership card that mentions `@here` and links the GitHub project.
 *
 *   `.partner add <guild id | invite>`  — create a partnership
 *   `.partner list [all]`               — list partnerships
 *   `.partner refresh <id>`             — repost the partnership card
 *   `.partner remove <id>`              — end a partnership (deletes the room)
 *   `.partner text <message>`           — customise the partnership message
 *   `.partner panel`                    — post a partnership room panel in a channel
 *
 * Everything here is restricted to the bot owner (`OWNER_ID`). If `OWNER_ID`
 * is not configured the command refuses to run rather than guessing.
 */

const {
  ChannelType,
  PermissionFlagsBits,
  PermissionsBitField,
  OAuth2Scopes,
} = require('discord.js');
const config = require('../config');
const { createLogger } = require('../utils/logger');
const { UserError, friendlyDiscordError } = require('../utils/errors');
const {
  card,
  escapeText,
  kvLines,
  payloadFromCard,
  actionRow,
  button,
} = require('../utils/ui');
const { icon } = require('../utils/icons');
const { ackComponent, finishReply } = require('../utils/interact');
const { registerNamespace } = require('./interactions');
const { logEvent, kvBlock, userLine } = require('./modlog');
const { getSetting, setSetting, KEYS } = require('./settings');
const {
  createPartner,
  getPartner,
  findPartner,
  updatePartner,
  listPartners,
  removePartner,
} = require('../utils/db');
const { fullTimestamp, relativeTimestamp } = require('../utils/time');
const { REPO_URL, REPO_LABEL } = require('../utils/links');

const log = createLogger('Partner');

const PARTNER_TEXT_KEY = 'partner_message';
const PARTNER_CHANNEL_KEY = 'partner_channel_name';
const DEFAULT_CHANNEL_NAME = 'partnership';
const DEFAULT_PARTNER_TEXT =
  'DockeDock is an open-source Discord system bot for moderation, roles, protection and community tools. ' +
  'The whole project lives on GitHub — source code, updates and issues are all there.';
const MAX_PARTNER_TEXT_LENGTH = 400;
const MAX_CHANNEL_NAME_LENGTH = 60;
const PARTNER_ICON = 'megaphone';

// ---------------------------------------------------------------- settings

function getPartnerText(ownerGuildId) {
  const value = getSetting(ownerGuildId, PARTNER_TEXT_KEY, null);
  return typeof value === 'string' && value.trim().length ? value.trim() : DEFAULT_PARTNER_TEXT;
}

function setPartnerText(ownerGuildId, text) {
  return setSetting(ownerGuildId, PARTNER_TEXT_KEY, text || null);
}

function getPartnerChannelName(ownerGuildId) {
  const value = getSetting(ownerGuildId, PARTNER_CHANNEL_KEY, null);
  return typeof value === 'string' && value.length ? value : DEFAULT_CHANNEL_NAME;
}

function setPartnerChannelName(ownerGuildId, name) {
  return setSetting(ownerGuildId, PARTNER_CHANNEL_KEY, name || null);
}

/** True when the user is the configured bot owner. */
function isBotOwner(userId) {
  return Boolean(config.ownerId && config.ownerId === String(userId || ''));
}

/** The `.partner` command and every partner button require the bot owner. */
function assertBotOwner(userId) {
  if (!config.ownerId) {
    throw new UserError(
      'The bot owner is not configured. Set `OWNER_ID` in the bot environment to your Discord user ID and restart the bot.',
      { title: 'Docke Error' },
    );
  }
  if (!isBotOwner(userId)) {
    throw new UserError('`.partner` is limited to the bot owner.', { title: 'Docke Error' });
  }
  return true;
}

// ------------------------------------------------------------------ render

/** Bot invite link with the permissions a partnership setup needs. */
function buildBotInvite(client) {
  if (!client || typeof client.generateInvite !== 'function' || !client.application) return null;
  try {
    return client.generateInvite({
      scopes: [OAuth2Scopes.Bot, OAuth2Scopes.ApplicationsCommands],
      permissions: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ManageChannels,
        PermissionFlagsBits.MentionEveryone,
      ],
    });
  } catch (error) {
    log.debug('Could not generate the bot invite link', error);
    return null;
  }
}

/**
 * The public partnership card posted in the partner server's partnership room.
 * It mentions `@here` and links the open-source GitHub project — never the
 * owner's private server.
 */
function buildPartnershipCard({ partnerGuildId, partnerName, template, ownerGuildName }) {
  const gid = partnerGuildId || null;
  const text = String(template || DEFAULT_PARTNER_TEXT).trim();
  const partnerLabel = escapeText(partnerName || 'this server', 100);
  return card({
    type: 'info',
    title: 'Docke Partnership',
    icon: PARTNER_ICON,
    iconGuild: gid,
    body: `> @here **${partnerLabel}** is now an official partner of **DockeDock** — an open-source Discord system bot.`,
    blocks: [
      text,
      kvLines([
        ['Project', `**DockeDock** — open source on GitHub`],
        ['Repository', REPO_URL],
        ['Partner Server', partnerLabel],
      ]),
      '-# Thank you for partnering with DockeDock. Everything about the project is on GitHub.',
    ],
    rows: [
      actionRow(
        button({
          id: 'partner:link',
          label: 'View Project on GitHub',
          url: REPO_URL,
        }),
      ),
    ],
    timestamp: true,
  });
}

/** Body payload for the partner room message, allowing the `@here` ping. */
function partnershipPayload(built) {
  const payload = payloadFromCard(built);
  payload.allowedMentions = { parse: ['everyone'], users: [], roles: [], repliedUser: false };
  return payload;
}

/** The success card shown to the owner after creating a partnership. */
function buildPartnerCreatedCard(record, channelUrl) {
  const gid = record.owner_guild_id || null;
  const safe = icon('safe', gid);
  const rows = [];
  if (channelUrl) {
    rows.push(
      actionRow(
        button({ id: 'partner:open', label: 'Open Partnership Room', url: channelUrl }),
        button({ id: `partner:refresh:${record.id}`, label: 'Repost Message' }),
        button({ id: `partner:remove:${record.id}`, label: 'End Partnership' }),
      ),
    );
  } else {
    rows.push(
      actionRow(
        button({ id: `partner:refresh:${record.id}`, label: 'Repost Message' }),
        button({ id: `partner:remove:${record.id}`, label: 'End Partnership' }),
      ),
    );
  }
  return card({
    type: 'success',
    title: 'Docke Created Partnership',
    icon: 'megaphone',
    iconGuild: gid,
    body: `> ${safe ? `${safe} ` : ''}**DockeDock** is now partnered with **${escapeText(record.partner_name, 100)}**.`,
    blocks: [
      kvLines([
        ['Partnership ID', `\`${record.id}\``],
        ['Partner Server', escapeText(record.partner_name, 100)],
        ['Partner Guild ID', `\`${record.partner_guild_id}\``],
        ['Partnership Room', record.channel_id ? `<#${record.channel_id}>` : 'Unknown'],
        ['Partnership Message', record.message_id ? `\`${record.message_id}\`` : 'Not posted'],
        ['Created', `${fullTimestamp(record.created_at)} (${relativeTimestamp(record.created_at)})`],
      ]),
    ],
    rows,
    timestamp: true,
  });
}

/** `.partner` status card when no subcommand is given. */
function buildPartnerStatusCard(guild, ownerId) {
  const gid = guild?.id || null;
  const text = getPartnerText(guild?.id);
  const channelName = getPartnerChannelName(guild?.id);
  const active = listPartners(guild?.id, 'active').length;
  return card({
    type: 'info',
    title: 'Docke Partnership',
    icon: 'megaphone',
    iconGuild: gid,
    body: '> Partner the open-source **DockeDock** project with another Discord server.',
    blocks: [
      kvLines([
        ['Bot Owner', ownerId ? `<@${ownerId}>` : 'Not configured'],
        ['Active Partnerships', `${active}`],
        ['Default Room Name', `\`${channelName}\``],
        ['Partnership Message', escapeText(text, MAX_PARTNER_TEXT_LENGTH)],
        ['Project', REPO_URL],
      ]),
      '**Commands**\n`.partner add <guild id | invite>` — create a partnership\n`.partner list [all]` — list partnerships\n`.partner refresh <id>` — repost the partnership card\n`.partner remove <id>` — end a partnership (deletes the room)\n`.partner text <message>` — customise the partnership message',
    ],
    timestamp: true,
  });
}

/** `.partner list` card. */
function buildPartnerListCard(guild, partners, options = {}) {
  const gid = guild?.id || null;
  if (!partners.length) {
    return card({
      type: 'info',
      title: 'Docke Partnerships',
      icon: 'megaphone',
      iconGuild: gid,
      body: options.showAll
        ? '> No partnerships were ever created.'
        : '> There are no active partnerships. Start one with `.partner add <guild id | invite>`.',
      timestamp: true,
    });
  }
  const lines = partners.slice(0, 15).map(record => {
    const status = record.status === 'active' ? 'Active' : 'Ended';
    const channel = record.channel_id ? `<#${record.channel_id}>` : 'No room';
    return `- **#${record.id}** — ${escapeText(record.partner_name, 80)} (\`${record.partner_guild_id}\`) • ${status} • ${channel} • ${relativeTimestamp(record.created_at)}`;
  });
  return card({
    type: 'info',
    title: 'Docke Partnerships',
    icon: 'megaphone',
    iconGuild: gid,
    body: `> **${partners.length}** ${options.showAll ? 'partnership(s) in total' : 'active partnership(s)'}.`,
    blocks: [lines.join('\n'), '-# `.partner refresh <id>` reposts the card • `.partner remove <id>` ends a partnership.'],
    timestamp: true,
  });
}

/** Card shown when the bot is not in the partner server yet. */
function buildInviteNeededCard(client, targetGuildId, guild) {
  const gid = guild?.id || null;
  const invite = buildBotInvite(client);
  const rows = [];
  if (invite) {
    rows.push(
      actionRow(
        button({ id: 'partner:invitebot', label: 'Add DockeDock to the Partner Server', url: invite }),
      ),
    );
  }
  return card({
    type: 'warning',
    title: 'Docke Partnership',
    icon: 'megaphone',
    iconGuild: gid,
    body: `> I am not in the partner server yet${targetGuildId ? ` (\`${targetGuildId}\`)` : ''}.`,
    blocks: [
      invite
        ? `1. Use the button below to add **DockeDock** to the partner server.\n2. Make sure I can **View Channels**, **Send Messages**, **Manage Channels** and **Mention @everyone, @here** there.\n3. Run \`.partner add ${targetGuildId || '<guild id | invite>'}\` again.`
        : 'I could not generate an invite link — check `client.application` is ready, then add the bot to the partner server manually and run `.partner add` again.',
    ],
    rows,
    timestamp: true,
  });
}

// ------------------------------------------------------------- resolution

/**
 * Resolve the partner guild from a guild id or an invite link/code.
 * Returns `{ guild, guildId, guildName, invite }` — `guild` is null when the
 * bot is not in that server.
 */
async function resolvePartnerGuild(client, input) {
  const raw = String(input || '').trim();
  if (!raw) return null;

  // Plain guild id
  if (/^\d{15,25}$/.test(raw)) {
    const guild = client.guilds?.cache?.get?.(raw)
      || (typeof client.guilds?.fetch === 'function' ? await client.guilds.fetch(raw).catch(() => null) : null);
    return { guild: guild || null, guildId: raw, guildName: guild?.name || null, invite: null };
  }

  // Invite link or code
  const codeMatch = raw.match(/(?:discord(?:app)?\.com\/invite\/|discord\.gg\/|dsc\.gg\/)?([A-Za-z0-9-]{2,32})\/?$/);
  const code = codeMatch ? codeMatch[1] : raw.replace(/^https?:\/\//i, '');
  if (!code) return null;
  try {
    const invite = await client.fetchInvite(code);
    const inviteGuild = invite?.guild || null;
    if (!inviteGuild?.id) return null;
    const guild = client.guilds?.cache?.get?.(inviteGuild.id) || null;
    return { guild, guildId: inviteGuild.id, guildName: inviteGuild.name || guild?.name || null, invite: invite?.url || null };
  } catch (error) {
    log.debug('Could not resolve the invite', error);
    return null;
  }
}

/** Channel URL for a guild channel (for link buttons). */
function channelUrl(guildId, channelId) {
  if (!guildId || !channelId) return null;
  return `https://discord.com/channels/${guildId}/${channelId}`;
}

// --------------------------------------------------------------- creation

/**
 * Ensure the partnership room exists in the partner server and post the
 * partnership card there. Returns `{ channel, message }`.
 */
async function createPartnershipRoom(partnerGuild, ownerGuild, options = {}) {
  const me = partnerGuild?.members?.me || null;
  if (me && typeof me.permissions?.has === 'function') {
    const required = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages];
    if (!me.permissions.has(required)) {
      throw new UserError(
        `I cannot post in **${escapeText(partnerGuild.name, 80)}**: I am missing **View Channels** and **Send Messages** there.`,
      );
    }
  }

  const ownerGuildName = ownerGuild?.name || 'DockeDock';
  const roomName = options.channelName || DEFAULT_CHANNEL_NAME;
  let channel = options.channel || null;

  if (!channel) {
    // Reuse a partnership room that already exists by name.
    const existing = partnerGuild.channels?.cache
      ? [...partnerGuild.channels.cache.values()].find(
        ch => ch.type === ChannelType.GuildText && String(ch.name || '').toLowerCase() === roomName.toLowerCase(),
      )
      : null;
    channel = existing || null;
  }

  if (!channel) {
    const canManage = !me || typeof me.permissions?.has !== 'function' || me.permissions.has(PermissionFlagsBits.ManageChannels);
    if (!canManage) {
      throw new UserError(
        `I need the **Manage Channels** permission in **${escapeText(partnerGuild.name, 80)}** to create the partnership room.`,
      );
    }
    try {
      channel = await partnerGuild.channels.create({
        name: roomName,
        type: ChannelType.GuildText,
        topic: `Partnership with DockeDock — an open-source Discord system bot. ${REPO_URL}`,
        reason: `DockeDock partnership with ${ownerGuildName}`,
      });
    } catch (error) {
      throw new UserError(`The partnership room could not be created: ${friendlyDiscordError(error)}`);
    }
  }

  // Make sure the bot can ping @here in the partner server: the partnership
  // message relies on it. When the permission is missing the card still posts,
  // just without the ping.
  const canMentionEveryone = !me || typeof me.permissions?.has !== 'function'
    || me.permissions.has(PermissionFlagsBits.MentionEveryone);

  const template = getPartnerText(ownerGuild?.id);
  const built = buildPartnershipCard({
    partnerGuildId: partnerGuild.id,
    partnerName: partnerGuild.name,
    template,
    ownerGuildName,
  });
  const payload = partnershipPayload(built);
  if (!canMentionEveryone) payload.allowedMentions = { parse: [], users: [], roles: [], repliedUser: false };

  let message;
  try {
    message = await channel.send(payload);
  } catch (error) {
    throw new UserError(`The partnership message could not be posted in <#${channel.id}>: ${friendlyDiscordError(error)}`);
  }
  return { channel, message, canMentionEveryone };
}

/** Create (or reuse) the partnership and persist it. */
async function createPartnership(client, ownerGuild, partnerGuild, options = {}) {
  const existing = findPartner(ownerGuild.id, partnerGuild.id);
  if (existing && existing.status === 'active' && !options.allowDuplicate) {
    return { partner: existing, created: false };
  }
  const roomName = options.channelName || getPartnerChannelName(ownerGuild.id) || DEFAULT_CHANNEL_NAME;
  const { channel, message, canMentionEveryone } = await createPartnershipRoom(partnerGuild, ownerGuild, { channelName: roomName });

  const record = createPartner(ownerGuild.id, {
    partnerGuildId: partnerGuild.id,
    partnerName: partnerGuild.name || 'Partner Server',
    inviteUrl: options.inviteUrl || null,
    channelId: channel.id,
    messageId: message?.id || null,
    createdBy: options.createdBy || null,
  });

  await logEvent(ownerGuild, {
    type: 'info',
    title: 'Started Partnership',
    blocks: [
      kvBlock([
        ['Partnership ID', record ? `\`${record.id}\`` : 'Unknown'],
        ['Partner Server', `${escapeText(partnerGuild.name || 'Partner', 80)} (\`${partnerGuild.id}\`)`],
        ['Partnership Room', `<#${channel.id}>`],
        ['Mention @here', canMentionEveryone ? 'Included' : 'Permission missing — posted without the ping'],
        ['Created By', userLine(options.createdByUser)],
      ]),
    ],
    dedupeKey: `partner-start:${partnerGuild.id}:${Date.now()}`,
  });

  return { partner: record, created: true, channel, message, canMentionEveryone };
}

/** Repost the partnership card in the partner server's room. */
async function refreshPartnership(client, record) {
  const partnerGuild = client.guilds?.cache?.get?.(record.partner_guild_id)
    || (typeof client.guilds?.fetch === 'function' ? await client.guilds.fetch(record.partner_guild_id).catch(() => null) : null);
  if (!partnerGuild) throw new UserError('I am no longer in that partner server.');
  let channel = partnerGuild.channels?.cache?.get?.(record.channel_id) || null;
  if (!channel && typeof partnerGuild.channels?.fetch === 'function') {
    channel = await partnerGuild.channels.fetch(record.channel_id).catch(() => null);
  }
  if (!channel) throw new UserError('The partnership room no longer exists in that partner server.');

  const ownerGuild = client.guilds?.cache?.get?.(record.owner_guild_id) || null;
  const built = buildPartnershipCard({
    partnerGuildId: partnerGuild.id,
    partnerName: partnerGuild.name || record.partner_name,
    template: getPartnerText(record.owner_guild_id),
    ownerGuildName: ownerGuild?.name || 'DockeDock',
  });
  const payload = partnershipPayload(built);

  // Edit the existing message when possible, otherwise send a new card.
  if (record.message_id) {
    try {
      const existing = await channel.messages.fetch(record.message_id).catch(() => null);
      if (existing) {
        await existing.edit(payload);
        return { channel, message: existing, edited: true };
      }
    } catch (error) {
      log.debug('Could not edit the partnership message; posting a new one', error);
    }
  }
  const message = await channel.send(payload);
  updatePartner(record.id, { message_id: message?.id || record.message_id });
  return { channel, message, edited: false };
}

/** End a partnership: delete the partnership room when possible. */
async function endPartnership(client, record) {
  const partnerGuild = client.guilds?.cache?.get?.(record.partner_guild_id)
    || (typeof client.guilds?.fetch === 'function' ? await client.guilds.fetch(record.partner_guild_id).catch(() => null) : null);
  let deletedChannel = false;
  if (partnerGuild && record.channel_id) {
    let channel = partnerGuild.channels?.cache?.get?.(record.channel_id) || null;
    if (!channel && typeof partnerGuild.channels?.fetch === 'function') {
      channel = await partnerGuild.channels.fetch(record.channel_id).catch(() => null);
    }
    if (channel && typeof channel.delete === 'function') {
      const me = partnerGuild.members?.me;
      const canDelete = !me || typeof me.permissions?.has !== 'function' || me.permissions.has(PermissionFlagsBits.ManageChannels);
      if (canDelete) {
        try {
          await channel.delete('DockeDock partnership ended');
          deletedChannel = true;
        } catch (error) {
          log.debug('Could not delete the partnership room', error);
        }
      }
    }
  }
  const updated = updatePartner(record.id, { status: 'ended', ended_at: Date.now() });
  return { partner: updated || { ...record, status: 'ended' }, deletedChannel };
}

// ------------------------------------------------------------ interactions

function interactionOwner(interaction) {
  const userId = interaction.user?.id || interaction.member?.id;
  return isBotOwner(userId);
}

function getInteractionPartner(interaction, id) {
  const record = getPartner(id);
  const ownerGuildId = interaction.guildId || interaction.guild?.id;
  return record && ownerGuildId && record.owner_guild_id === ownerGuildId ? record : null;
}

async function deny(interaction) {
  await finishReply(
    interaction,
    card({
      type: 'error',
      title: 'Docke Error',
      body: '> `.partner` actions are limited to the bot owner.',
      timestamp: true,
    }),
    { acknowledged: true },
  );
}

async function handlePartnerButton(interaction, parts) {
  const action = parts?.action || '';
  const id = Number.parseInt(Array.isArray(parts?.rest) ? parts.rest[0] : '', 10);
  const acknowledged = await ackComponent(interaction);
  if (!interactionOwner(interaction)) {
    await deny(interaction);
    return;
  }

  if (action === 'refresh') {
    const record = getInteractionPartner(interaction, id);
    if (!record) {
      await finishReply(interaction, card({ type: 'error', title: 'Docke Error', body: '> That partnership no longer exists.', timestamp: true }), { acknowledged });
      return;
    }
    try {
      const result = await refreshPartnership(interaction.client, record);
      await finishReply(
        interaction,
        card({
          type: 'success',
          title: 'Docke Reposted Partnership',
          icon: 'megaphone',
          iconGuild: interaction.guildId,
          body: `> The partnership card for **${escapeText(record.partner_name, 80)}** was ${result.edited ? 'updated' : 'posted again'} in <#${result.channel.id}>.`,
          timestamp: true,
        }),
        { acknowledged },
      );
    } catch (error) {
      const isUser = error instanceof UserError;
      await finishReply(
        interaction,
        card({ type: 'error', title: 'Docke Error', body: `> ${isUser ? error.message : friendlyDiscordError(error)}`, timestamp: true }),
        { acknowledged },
      );
    }
    return;
  }

  if (action === 'remove') {
    const record = getInteractionPartner(interaction, id);
    if (!record) {
      await finishReply(interaction, card({ type: 'error', title: 'Docke Error', body: '> That partnership no longer exists.', timestamp: true }), { acknowledged });
      return;
    }
    await finishReply(
      interaction,
      card({
        type: 'warning',
        title: 'Docke End Partnership',
        icon: 'warning',
        iconGuild: interaction.guildId,
        body: `> End the partnership with **${escapeText(record.partner_name, 80)}**?`,
        blocks: ['The partnership room in the partner server will be **deleted**. This cannot be undone.'],
        rows: [
          actionRow(
            button({ id: `partner:confirmremove:${record.id}`, label: 'End Partnership' }),
            button({ id: `partner:cancel:${record.id}`, label: 'Cancel' }),
          ),
        ],
        timestamp: true,
      }),
      { acknowledged },
    );
    return;
  }

  if (action === 'confirmremove') {
    const record = getInteractionPartner(interaction, id);
    if (!record) {
      await finishReply(interaction, card({ type: 'error', title: 'Docke Error', body: '> That partnership no longer exists.', timestamp: true }), { acknowledged });
      return;
    }
    const result = await endPartnership(interaction.client, record);
    if (interaction.guild) {
      await logEvent(interaction.guild, {
        type: 'warning',
        title: 'Ended Partnership',
        blocks: [
          kvBlock([
            ['Partnership ID', `\`${record.id}\``],
            ['Partner Server', `${escapeText(record.partner_name, 80)} (\`${record.partner_guild_id}\`)`],
            ['Partnership Room', result.deletedChannel ? 'Deleted' : 'Could not be deleted'],
            ['Ended By', userLine(interaction.user)],
          ]),
        ],
        dedupeKey: `partner-end:${record.id}`,
      });
    }
    await finishReply(
      interaction,
      card({
        type: 'success',
        title: 'Docke Ended Partnership',
        icon: 'megaphone',
        iconGuild: interaction.guildId,
        body: `> The partnership with **${escapeText(record.partner_name, 80)}** has ended.`,
        blocks: [`Partnership room: ${result.deletedChannel ? 'deleted' : 'could not be deleted (missing permissions or already gone)'}.`],
        timestamp: true,
      }),
      { acknowledged },
    );
    return;
  }

  if (action === 'cancel') {
    await finishReply(
      interaction,
      card({ type: 'neutral', title: 'Docke Partnership', body: '> The partnership was kept.', timestamp: true }),
      { acknowledged },
    );
    return;
  }

  throw new UserError('Unknown partnership action.');
}

registerNamespace('partner', {
  button: handlePartnerButton,
});

// -------------------------------------------------------------- panel flow

/**
 * `.partner panel [#channel]` — post a clean partnership info card (no ping)
 * that links the GitHub project; handy for the owner's announcement channel.
 */
function buildPartnerPanelCard(guild) {
  const gid = guild?.id || null;
  const text = getPartnerText(guild?.id);
  return card({
    type: 'info',
    title: 'Docke Partnership',
    icon: 'megaphone',
    iconGuild: gid,
    body: '> **DockeDock** is open source — partner with us on GitHub.',
    blocks: [
      text,
      kvLines([
        ['Repository', REPO_URL],
        ['Project', 'DockeDock — open-source Discord system bot'],
      ]),
      '-# Want to partner? The bot owner can run `.partner add <guild id | invite>`.',
    ],
    rows: [
      actionRow(button({ id: 'partner:link', label: 'View Project on GitHub', url: REPO_URL })),
    ],
    timestamp: true,
  });
}

module.exports = {
  PARTNER_TEXT_KEY,
  PARTNER_CHANNEL_KEY,
  DEFAULT_CHANNEL_NAME,
  DEFAULT_PARTNER_TEXT,
  MAX_PARTNER_TEXT_LENGTH,
  MAX_CHANNEL_NAME_LENGTH,
  isBotOwner,
  assertBotOwner,
  getPartnerText,
  setPartnerText,
  getPartnerChannelName,
  setPartnerChannelName,
  buildBotInvite,
  buildPartnershipCard,
  partnershipPayload,
  buildPartnerCreatedCard,
  buildPartnerStatusCard,
  buildPartnerListCard,
  buildInviteNeededCard,
  buildPartnerPanelCard,
  resolvePartnerGuild,
  channelUrl,
  createPartnershipRoom,
  createPartnership,
  refreshPartnership,
  endPartnership,
  _internal: { handlePartnerButton, interactionOwner, getInteractionPartner },
};
