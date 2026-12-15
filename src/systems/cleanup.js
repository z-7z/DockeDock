'use strict';

/**
 * DockeDock controlled server cleanup (`.kill`).
 *
 * Safety model:
 *  - Nothing is deleted until an explicit final "Confirm Delete" button press.
 *  - "Delete All" additionally requires typing a modal confirmation phrase.
 *  - Every stage has a Cancel button; panels expire after a short time.
 *  - Interactions are bound to the administrator who started the flow.
 *  - Permissions and role hierarchy are re-checked immediately before deletion.
 *  - Deletions run sequentially with a small delay between requests.
 *  - Protected resources (@everyone, managed roles, roles/channels the bot cannot
 *    manage, configured protected resources) are never deleted.
 */

const {
  ChannelType,
  PermissionFlagsBits,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  ModalBuilder,
  LabelBuilder,
  TextInputBuilder,
  TextInputStyle,
  TextDisplayBuilder,
} = require('discord.js');
const { createLogger } = require('../utils/logger');
const { UserError, friendlyDiscordError } = require('../utils/errors');
const {
  card,
  payloadFromCard,
  escapeText,
  bulletList,
  clampText,
  actionRow,
  button,
  ButtonStyle,
  kvLines,
} = require('../utils/ui');
const {
  ackComponent,
  finishReply,
  sendEphemeral,
} = require('../utils/interact');
const { logEvent, kvBlock, userLine, resolveLogChannel, markOwnAction } = require('./modlog');
const { isProtectedResource } = require('../utils/db');
const { hasPermission, channelTypeLabel, resolveChannel } = require('../utils/discord');
const { registerNamespace } = require('./interactions');

const log = createLogger('Cleanup');

const PANEL_TTL_MS = 3 * 60 * 1000;
const CONFIRM_TTL_MS = 2 * 60 * 1000;
const DELETE_DELAY_MS = 350;
const PAGE_SIZE = 25;

const ROOM_TYPES = new Set([
  ChannelType.GuildText,
  ChannelType.GuildVoice,
  ChannelType.GuildStageVoice,
  ChannelType.GuildAnnouncement,
  ChannelType.GuildForum,
  ChannelType.GuildMedia,
]);

const TYPES = {
  rooms: {
    key: 'rooms',
    label: 'Rooms',
    one: 'Room',
    phrase: 'DELETE ALL ROOMS',
    description: 'Text, voice, stage, forum and announcement channels',
  },
  categories: {
    key: 'categories',
    label: 'Categories',
    one: 'Category',
    phrase: 'DELETE ALL CATEGORIES',
    description: 'Channel categories',
  },
  roles: {
    key: 'roles',
    label: 'Roles',
    one: 'Role',
    phrase: 'DELETE ALL ROLES',
    description: 'Server roles',
  },
  emojis: {
    key: 'emojis',
    label: 'Emojis',
    one: 'Emoji',
    phrase: 'DELETE ALL EMOJIS',
    description: 'Custom server emojis and stickers',
  },
};

const sessions = new Map(); // sessionId -> session
const activeByGuild = new Map(); // guildId -> sessionId
let sessionSeq = 0;

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function newSessionId() {
  sessionSeq += 1;
  return `k${sessionSeq.toString(36)}${Date.now().toString(36)}`;
}

function cleanupSession(session) {
  if (!session) return;
  sessions.delete(session.id);
  if (activeByGuild.get(session.guildId) === session.id) activeByGuild.delete(session.guildId);
}

function getSession(id) {
  const session = sessions.get(id);
  if (!session) return null;
  if (session.expiresAt <= Date.now() && !session.busy) {
    cleanupSession(session);
    return null;
  }
  return session;
}

function getActiveSessionForGuild(guildId) {
  const id = activeByGuild.get(guildId);
  if (!id) return null;
  const session = getSession(id);
  if (!session) {
    activeByGuild.delete(guildId);
    return null;
  }
  return session;
}

// ------------------------------------------------------------ snapshots

function protectedEntry(id, name, reason) {
  return { id, name, reason };
}

function roomChannels(guild) {
  return [...guild.channels.cache.values()].filter(channel => ROOM_TYPES.has(channel.type));
}

function categoryChannels(guild) {
  return [...guild.channels.cache.values()].filter(channel => channel.type === ChannelType.GuildCategory);
}

/**
 * Build a snapshot of deletable and protected resources of a type.
 * `activeChannelId` is protected unless `includeActiveChannel` is true
 * (only Select Specific mode lets an administrator explicitly select it).
 */
function buildSnapshot(guild, type, options = {}) {
  const me = guild.members.me;
  const activeChannelId = options.activeChannelId || null;
  const includeActiveChannel = Boolean(options.includeActiveChannel);
  const items = [];
  const protectedItems = [];

  if (!me) return { items, protectedItems, fetchedAt: Date.now() };

  if (type === 'rooms' || type === 'categories') {
    const channels = type === 'rooms' ? roomChannels(guild) : categoryChannels(guild);
    for (const channel of channels) {
      const display = channel.type === ChannelType.GuildCategory ? channel.name : `#${channel.name}`;
      if (isProtectedResource(guild.id, 'channel', channel.id)) {
        protectedItems.push(protectedEntry(channel.id, display, 'Protected by configuration'));
        continue;
      }
      if (!includeActiveChannel && activeChannelId && channel.id === activeChannelId) {
        protectedItems.push(protectedEntry(channel.id, display, 'Active cleanup channel'));
        continue;
      }
      if (channel.id === guild.rulesChannelId || channel.id === guild.publicUpdatesChannelId) {
        protectedItems.push(protectedEntry(channel.id, display, 'Rules or Community Updates channel'));
        continue;
      }
      const manageable = typeof channel.deletable === 'boolean' ? channel.deletable : Boolean(channel.manageable);
      if (!manageable) {
        protectedItems.push(protectedEntry(channel.id, display, 'I cannot manage this channel'));
        continue;
      }
      const entry = {
        id: channel.id,
        kind: channel.type === ChannelType.GuildCategory ? 'category' : 'channel',
        name: display,
        typeLabel: channelTypeLabel(channel.type),
      };
      if (type === 'categories') {
        entry.children = [...guild.channels.cache.values()]
          .filter(child => child.parentId === channel.id)
          .map(child => ({ id: child.id, name: `#${child.name}`, typeLabel: channelTypeLabel(child.type) }));
      }
      items.push(entry);
    }
  } else if (type === 'roles') {
    for (const role of guild.roles.cache.values()) {
      if (role.id === guild.id) {
        protectedItems.push(protectedEntry(role.id, '@everyone', 'The @everyone role cannot be deleted'));
        continue;
      }
      if (isProtectedResource(guild.id, 'role', role.id)) {
        protectedItems.push(protectedEntry(role.id, role.name, 'Protected by configuration'));
        continue;
      }
      if (role.managed) {
        protectedItems.push(protectedEntry(role.id, role.name, 'Managed by an integration or bot'));
        continue;
      }
      if (!hasPermission(me, PermissionFlagsBits.ManageRoles)) {
        protectedItems.push(protectedEntry(role.id, role.name, 'I do not have Manage Roles'));
        continue;
      }
      if (me.id !== guild.ownerId && me.roles.highest.comparePositionTo(role) <= 0) {
        protectedItems.push(protectedEntry(role.id, role.name, 'Role is at or above my highest role'));
        continue;
      }
      items.push({ id: role.id, kind: 'role', name: role.name, typeLabel: 'Role' });
    }
    items.sort((a, b) => {
      const roleA = guild.roles.cache.get(a.id);
      const roleB = guild.roles.cache.get(b.id);
      return (roleB?.position ?? 0) - (roleA?.position ?? 0);
    });
  } else if (type === 'emojis') {
    const canManageExpressions = hasPermission(me, PermissionFlagsBits.ManageGuildExpressions);
    for (const emoji of guild.emojis.cache.values()) {
      if (isProtectedResource(guild.id, 'emoji', emoji.id)) {
        protectedItems.push(protectedEntry(emoji.id, emoji.name, 'Protected by configuration'));
        continue;
      }
      if (!canManageExpressions) {
        protectedItems.push(protectedEntry(emoji.id, emoji.name, 'I do not have Manage Expressions'));
        continue;
      }
      if (emoji.managed) {
        protectedItems.push(protectedEntry(emoji.id, emoji.name, 'Managed by an integration'));
        continue;
      }
      items.push({
        id: emoji.id,
        kind: 'emoji',
        name: emoji.name,
        typeLabel: emoji.animated ? 'Animated emoji' : 'Emoji',
      });
    }
    for (const sticker of guild.stickers.cache.values()) {
      if (isProtectedResource(guild.id, 'sticker', sticker.id)) {
        protectedItems.push(protectedEntry(sticker.id, sticker.name, 'Protected by configuration'));
        continue;
      }
      if (!canManageExpressions) {
        protectedItems.push(protectedEntry(sticker.id, sticker.name, 'I do not have Manage Expressions'));
        continue;
      }
      items.push({ id: sticker.id, kind: 'sticker', name: sticker.name, typeLabel: 'Sticker' });
    }
  }

  return { items, protectedItems, fetchedAt: Date.now() };
}

async function refreshGuildCache(guild) {
  const jobs = [
    () => guild.roles.fetch(),
    () => guild.emojis.fetch(),
    () => guild.stickers.fetch(),
    () => guild.channels.fetch(),
  ];
  for (const job of jobs) {
    // eslint-disable-next-line no-await-in-loop
    try {
      await job();
    } catch {
      // keep whatever is cached
    }
  }
}

function allChildChannels(guild, categoryIds) {
  const set = new Set(categoryIds);
  return [...guild.channels.cache.values()].filter(
    channel => channel.parentId && set.has(channel.parentId) && channel.type !== ChannelType.GuildCategory,
  );
}

function phraseFor(session) {
  const type = TYPES[session.type];
  if (session.type === 'categories' && session.includeChildren) {
    return 'DELETE ALL CATEGORIES AND CHILDREN';
  }
  return type.phrase;
}

// ------------------------------------------------------------ rendering

function initialCard(sessionId, guildId) {
  return card({
    type: 'warning',
    title: 'Docke Cleanup',
    icon: 'trash',
    iconGuild: guildId,
    body: '> Select the type of server resources you want to manage.',
    blocks: [
      '**Warning**\nThis tool can permanently delete server resources. Review every selection before confirming.',
    ],
    rows: [
      actionRow(
        new StringSelectMenuBuilder()
          .setCustomId(`kill:type:${sessionId}`)
          .setPlaceholder('Select a resource type')
          .addOptions(
            Object.values(TYPES).map(type =>
              new StringSelectMenuOptionBuilder()
                .setLabel(type.label)
                .setValue(type.key)
                .setDescription(type.description),
            ),
          ),
      ),
      actionRow(button({ id: `kill:cancel:${sessionId}`, label: 'Cancel', style: ButtonStyle.Secondary })),
    ],
    timestamp: true,
  });
}

function renderTypeSelect(session) {
  const type = TYPES[session.type];
  const snapshot = session.snapshot || { items: [], protectedItems: [] };
  return card({
    type: 'warning',
    title: 'Docke Cleanup',
    icon: 'trash',
    iconGuild: session.guildId,
    body: `> **${type.label}** selected. Choose how you want to select resources.`,
    blocks: [
      kvBlock([
        ['Resource Type', type.label],
        ['Available', `${snapshot.items.length}`],
        ['Protected (will be skipped)', `${snapshot.protectedItems.length}`],
      ]),
    ],
    rows: [
      actionRow(
        new StringSelectMenuBuilder()
          .setCustomId(`kill:mode:${session.id}`)
          .setPlaceholder('Select a cleaning mode')
          .addOptions(
            new StringSelectMenuOptionBuilder()
              .setLabel('Select Specific')
              .setValue('specific')
              .setDescription('Pick one or more individual resources'),
            new StringSelectMenuOptionBuilder()
              .setLabel('Delete All')
              .setValue('all')
              .setDescription('Delete every matching resource in this category'),
          ),
      ),
      actionRow(
        button({ id: `kill:back:${session.id}`, label: 'Back', style: ButtonStyle.Secondary }),
        button({ id: `kill:cancel:${session.id}`, label: 'Cancel', style: ButtonStyle.Danger }),
      ),
    ],
    timestamp: true,
  });
}

function renderSelect(session) {
  const type = TYPES[session.type];
  const items = session.snapshot?.items || [];
  const totalPages = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
  session.page = Math.min(Math.max(0, session.page), totalPages - 1);
  const start = session.page * PAGE_SIZE;
  const pageItems = items.slice(start, start + PAGE_SIZE);

  const options = pageItems.map(item => {
    const option = new StringSelectMenuOptionBuilder()
      .setLabel(clampText(item.name || 'Unnamed', 100))
      .setValue(item.id)
      .setDescription(clampText(`${item.typeLabel} • ${item.id}`, 100));
    if (session.selections.has(item.id)) option.setDefault(true);
    return option;
  });

  const menu = new StringSelectMenuBuilder()
    .setCustomId(`kill:select:${session.id}`)
    .setPlaceholder(items.length ? 'Select resources to delete' : 'No deletable resources')
    .setMinValues(0)
    .setMaxValues(Math.max(1, options.length))
    .setDisabled(options.length === 0)
    .addOptions(options.length ? options : [new StringSelectMenuOptionBuilder().setLabel('None').setValue('none')]);

  const blocks = [
    kvBlock([
      ['Resource Type', type.label],
      ['Selected', `${session.selections.size} resource(s) selected`],
      ['Page', `${session.page + 1} / ${totalPages}`],
    ]),
  ];
  if (items.length === 0) {
    blocks.push('**No deletable resources**\nEvery matching resource is protected or I cannot manage it.');
  } else {
    blocks.push(
      '-# Selecting resources adds them to your selection. Deselecting everything on a page clears that page.\n-# Use Preview Selected when you are done.',
    );
  }
  if (session.snapshot?.protectedItems?.length) {
    blocks.push(
      `**Protected (skipped)**\n${bulletList(
        session.snapshot.protectedItems.map(p => `${escapeText(p.name, 80)} — ${p.reason}`),
        { maxChars: 500 },
      )}`,
    );
  }

  return card({
    type: 'warning',
    title: 'Docke Cleanup',
    icon: 'trash',
    iconGuild: session.guildId,
    body: `> Select the **${type.label}** you want to delete.`,
    blocks,
    rows: [
      actionRow(menu),
      // Row order: navigation first, then the action, then the danger exit.
      actionRow(
        button({
          id: `kill:prev:${session.id}`,
          label: 'Previous Page',
          style: ButtonStyle.Secondary,
          disabled: session.page <= 0,
        }),
        button({
          id: `kill:next:${session.id}`,
          label: 'Next Page',
          style: ButtonStyle.Secondary,
          disabled: session.page >= totalPages - 1,
        }),
        button({ id: `kill:back:${session.id}`, label: 'Back', style: ButtonStyle.Secondary }),
      ),
      actionRow(
        button({
          id: `kill:preview:${session.id}`,
          label: 'Preview Selected',
          style: ButtonStyle.Primary,
          disabled: session.selections.size === 0,
        }),
        button({ id: `kill:cancel:${session.id}`, label: 'Cancel', style: ButtonStyle.Danger }),
      ),
    ],
    timestamp: true,
  });
}

function selectedItems(session) {
  const items = session.snapshot?.items || [];
  return items.filter(item => session.selections.has(item.id));
}

function categoryChildBlock(session, children) {
  const note =
    '**Child Channels**\nDeleting a category does not delete its child channels. Child channels are preserved and moved out of the category unless you explicitly enable child deletion below.';
  const mode = session.includeChildren
    ? '**Include Child Channels: On**\nChild channels listed here will also be deleted. Protected channels are skipped.'
    : '**Include Child Channels: Off**\nChild channels will be preserved.';
  const list = children.length
    ? bulletList(children.map(child => `${escapeText(child.name, 70)} \`${child.id}\``), { maxChars: 600 })
    : 'None';
  return `${note}\n${mode}\n${list}`;
}

function renderPreview(session, actorMember) {
  const type = TYPES[session.type];
  const blocks = [];
  const snapshot = session.snapshot || { items: [], protectedItems: [] };
  const actor = actorMember || session.actorMember;

  blocks.push('> Review the resources selected for deletion.');

  if (session.mode === 'specific') {
    const chosen = selectedItems(session);
    blocks.push(`**Resource Type**\n${type.label}`);
    const lines = chosen.map(item => `${escapeText(item.name, 80)} \`${item.id}\` (${item.typeLabel})`);
    blocks.push(`**Selected Resources**\n${chosen.length ? bulletList(lines, { maxChars: 1300 }) : '- None'}`);
    if (session.type === 'categories') {
      const children = allChildChannels(session.guild, chosen.map(c => c.id));
      blocks.push(categoryChildBlock(session, children));
      if (chosen.some(c => c.id === session.channelId)) {
        blocks.push('**Note**\nThis channel is where the cleanup panel is running. It will be deleted last.');
      }
    }
  } else {
    const items = snapshot.items;
    blocks.push(`**Resource Type**\n${type.label}`);
    blocks.push('**Mode**\nDelete All');
    blocks.push(`**Matching Resources**\n${items.length} matching resource(s) will be deleted.`);
    blocks.push(
      `**Resources**\n${items.length ? bulletList(items.map(i => `${escapeText(i.name, 80)} \`${i.id}\``), { maxChars: 1100 }) : 'None'}`,
    );
    if (session.type === 'categories') {
      const children = allChildChannels(session.guild, items.map(c => c.id));
      blocks.push(categoryChildBlock(session, children));
    }
  }

  blocks.push(`**Acting Administrator**\n${escapeText(actor?.user?.username || actor?.username || 'Unknown', 64)} (${session.userId})`);
  blocks.push(
    `**Protected (will be skipped)**\n${bulletList(
      snapshot.protectedItems.map(p => `${escapeText(p.name, 80)} — ${p.reason}`),
      { maxChars: 550, empty: 'None' },
    )}`,
  );
  blocks.push('-# No changes have been made yet.');
  blocks.push('**This action cannot be automatically undone.**');

  const rows = [];
  if (session.type === 'categories') {
    rows.push(
      actionRow(
        button({
          id: `kill:children:${session.id}`,
          label: session.includeChildren ? 'Include Child Channels: On' : 'Include Child Channels: Off',
          style: session.includeChildren ? ButtonStyle.Danger : ButtonStyle.Secondary,
        }),
      ),
    );
  }

  const hasTargets = session.mode === 'specific' ? session.selections.size > 0 : snapshot.items.length > 0;
  rows.push(
    actionRow(
      button({
        id: session.mode === 'all' ? `kill:confirmall:${session.id}` : `kill:confirm:${session.id}`,
        label: 'Confirm Delete',
        style: ButtonStyle.Danger,
        disabled: !hasTargets,
      }),
      button({ id: `kill:cancel:${session.id}`, label: 'Cancel', style: ButtonStyle.Secondary }),
    ),
  );

  return card({
    type: 'warning',
    title: 'Prepared Cleanup',
    icon: 'trash',
    iconGuild: session.guildId,
    body:
      session.mode === 'all'
        ? '> Every matching resource in this category will be deleted.'
        : undefined,
    blocks,
    rows,
    timestamp: true,
  });
}

function renderProgressCard(session) {
  return card({
    type: 'warning',
    title: 'Docke Working',
    icon: 'trash',
    iconGuild: session.guildId,
    body: '> Cleanup operation in progress.',
    blocks: [`**Resource Type**\n${TYPES[session.type].label}`, '-# Deleting resources sequentially. Please wait.'],
    timestamp: true,
  });
}

function renderCompletionCard(results) {
  const { deleted, failed, skipped, failureNotes } = results;
  const blocks = [];
  if (failureNotes && failureNotes.length) {
    blocks.push(`**Failures**\n${bulletList(failureNotes, { maxChars: 1200 })}`);
  }
  return card({
    type: failed.length > 0 ? 'warning' : 'success',
    title: 'Docke Completed Cleanup',
    icon: failed.length > 0 ? 'deny' : 'safe',
    iconGuild: results.guildId || null,
    body: '> Cleanup operation completed.',
    blocks: [
      `**Deleted:** ${deleted.length}\n**Failed:** ${failed.length}\n**Skipped:** ${skipped.length}`,
      ...blocks,
      '-# Check the moderation log for the full operation report.',
    ],
    timestamp: true,
  });
}

function renderCancelledCard() {
  return card({
    type: 'neutral',
    title: 'Docke Cancelled Cleanup',
    body: '> Cleanup cancelled. No resources were deleted.',
    timestamp: true,
  });
}

function renderExpiredCard() {
  return card({
    type: 'neutral',
    title: 'Docke Ended Cleanup',
    body: '> This cleanup panel has expired. Run `.kill` again to start a new session.',
    timestamp: true,
  });
}

// ------------------------------------------------------------ logging

function logBlockFor(session, actor) {
  return kvLines([
    ['Administrator', userLine(actor?.user || actor)],
    ['Resource Type', TYPES[session.type]?.label || session.type || 'Unknown'],
    ['Mode', session.mode === 'all' ? 'Delete All' : 'Select Specific'],
  ]);
}

async function logStarted(guild, session, actor) {
  await logEvent(guild, {
    type: 'warning',
    title: 'Started Cleanup',
    blocks: [
      kvBlock([
        ['Administrator', userLine(actor?.user || actor)],
        ['Channel', `<#${session.channelId}>`],
        ['Status', 'Panel opened; nothing has been deleted.'],
      ]),
    ],
  });
}

async function logPreview(guild, session, actor) {
  const count = session.mode === 'specific' ? selectedItems(session).length : (session.snapshot?.items || []).length;
  await logEvent(guild, {
    type: 'warning',
    title: 'Prepared Cleanup',
    blocks: [
      logBlockFor(session, actor),
      kvBlock([
        ['Resources', `${count}`],
        [
          'Selection',
          session.mode === 'specific'
            ? bulletList(selectedItems(session).map(i => `${escapeText(i.name, 70)} \`${i.id}\``), { maxChars: 700 })
            : 'All matching resources',
        ],
        [
          'Child Channels',
          session.type === 'categories' ? (session.includeChildren ? 'Included' : 'Preserved') : undefined,
        ],
      ]),
      '-# Nothing has been deleted yet.',
    ],
  });
}

async function logConfirmation(guild, session, actor, viaModal) {
  await logEvent(guild, {
    type: 'warning',
    title: 'Confirmed Cleanup',
    blocks: [
      logBlockFor(session, actor),
      kvBlock([
        ['Confirmed Via', viaModal ? 'Typed modal confirmation' : 'Confirm Delete button'],
        ['Time', `<t:${Math.floor(Date.now() / 1000)}:f>`],
      ]),
    ],
  });
}

async function sendLogCard(guild, built) {
  try {
    const channel = await resolveLogChannel(guild);
    if (!channel) return false;
    await channel.send(payloadFromCard(built));
    return true;
  } catch (error) {
    log.debug('Cleanup log delivery failed', error);
    return false;
  }
}

async function logResults(guild, session, actor, results) {
  await sendLogCard(
    guild,
    card({
      type: results.failed.length ? 'warning' : 'success',
      title: 'Finished Cleanup',
      blocks: [
        logBlockFor(session, actor),
        kvBlock([
          ['Deleted', `${results.deleted.length}`],
          ['Failed', `${results.failed.length}`],
          ['Skipped', `${results.skipped.length}`],
          ['Completed', `<t:${Math.floor(Date.now() / 1000)}:f>`],
        ]),
      ],
      timestamp: true,
    }),
  );

  const actorTag = `${actor?.user?.username || 'Unknown'} (${session.userId})`;
  const allLines = [
    ...results.deleted.map(
      r => `- [Deleted] ${escapeText(r.name, 60)} \`${r.id}\` — ${r.kind} — by ${escapeText(actorTag, 70)}`,
    ),
    ...results.failed.map(
      r => `- [Failed] ${escapeText(r.name, 60)} \`${r.id}\` — ${escapeText(r.reason || 'Unknown error', 120)}`,
    ),
    ...results.skipped.map(
      r => `- [Skipped] ${escapeText(r.name, 60)} \`${r.id}\` — ${escapeText(r.reason || 'Skipped', 120)}`,
    ),
  ];

  const chunks = [];
  let current = [];
  let currentLength = 0;
  for (const line of allLines) {
    if (currentLength + line.length + 1 > 1800 && current.length) {
      chunks.push(current);
      current = [];
      currentLength = 0;
    }
    current.push(line);
    currentLength += line.length + 1;
  }
  if (current.length) chunks.push(current);

  for (const chunk of chunks.slice(0, 10)) {
    // eslint-disable-next-line no-await-in-loop
    await sendLogCard(
      guild,
      card({
        type: 'neutral',
        title: 'Reported Cleanup Details',
        body: chunk.join('\n'),
        timestamp: true,
      }),
    );
  }
}

// ------------------------------------------------------------ deletion

async function deleteOne(guild, item, context) {
  const reason = `DockeDock cleanup by ${context.actorTag}`;

  if (item.kind === 'channel' || item.kind === 'category') {
    const channel = guild.channels.cache.get(item.id) || (await resolveChannel(guild, item.id));
    if (!channel) return { status: 'skipped', reason: 'Already deleted' };
    if (isProtectedResource(guild.id, 'channel', channel.id)) {
      return { status: 'skipped', reason: 'Protected by configuration' };
    }
    if (channel.id === guild.rulesChannelId || channel.id === guild.publicUpdatesChannelId) {
      return { status: 'skipped', reason: 'Rules or Community Updates channel' };
    }
    if (channel.id === context.activeChannelId && !context.explicitActiveChannel) {
      return { status: 'skipped', reason: 'Active cleanup channel' };
    }
    if (!channel.deletable) return { status: 'failed', reason: 'I cannot manage this channel' };
    try {
      await channel.delete(reason);
      markOwnAction(guild.id, 'channel', channel.id);
      return { status: 'deleted' };
    } catch (error) {
      return { status: 'failed', reason: friendlyDiscordError(error) };
    }
  }

  if (item.kind === 'role') {
    const role = guild.roles.cache.get(item.id);
    if (!role) return { status: 'skipped', reason: 'Already deleted' };
    if (role.id === guild.id) return { status: 'skipped', reason: 'The @everyone role cannot be deleted' };
    if (isProtectedResource(guild.id, 'role', role.id)) return { status: 'skipped', reason: 'Protected by configuration' };
    if (role.managed) return { status: 'skipped', reason: 'Managed by an integration or bot' };
    const me = guild.members.me;
    if (!me || !hasPermission(me, PermissionFlagsBits.ManageRoles)) {
      return { status: 'failed', reason: 'I do not have Manage Roles' };
    }
    if (me.id !== guild.ownerId && me.roles.highest.comparePositionTo(role) <= 0) {
      return { status: 'skipped', reason: 'Role is at or above my highest role' };
    }
    try {
      await role.delete(reason);
      markOwnAction(guild.id, 'role', role.id);
      return { status: 'deleted' };
    } catch (error) {
      return { status: 'failed', reason: friendlyDiscordError(error) };
    }
  }

  if (item.kind === 'emoji') {
    const emoji = guild.emojis.cache.get(item.id);
    if (!emoji) return { status: 'skipped', reason: 'Already deleted' };
    if (isProtectedResource(guild.id, 'emoji', emoji.id)) return { status: 'skipped', reason: 'Protected by configuration' };
    const me = guild.members.me;
    if (!me || !hasPermission(me, PermissionFlagsBits.ManageGuildExpressions)) {
      return { status: 'failed', reason: 'I do not have Manage Expressions' };
    }
    if (emoji.managed) return { status: 'skipped', reason: 'Managed by an integration' };
    try {
      await emoji.delete(reason);
      markOwnAction(guild.id, 'emoji', emoji.id);
      return { status: 'deleted' };
    } catch (error) {
      return { status: 'failed', reason: friendlyDiscordError(error) };
    }
  }

  if (item.kind === 'sticker') {
    const sticker = guild.stickers.cache.get(item.id);
    if (!sticker) return { status: 'skipped', reason: 'Already deleted' };
    if (isProtectedResource(guild.id, 'sticker', sticker.id)) {
      return { status: 'skipped', reason: 'Protected by configuration' };
    }
    const me = guild.members.me;
    if (!me || !hasPermission(me, PermissionFlagsBits.ManageGuildExpressions)) {
      return { status: 'failed', reason: 'I do not have Manage Expressions' };
    }
    try {
      await guild.stickers.delete(sticker.id, reason);
      markOwnAction(guild.id, 'sticker', sticker.id);
      return { status: 'deleted' };
    } catch (error) {
      return { status: 'failed', reason: friendlyDiscordError(error) };
    }
  }

  return { status: 'skipped', reason: 'Unsupported resource type' };
}

/**
 * Build the ordered list of items to delete for the session at confirm time.
 * Recomputes Delete All targets from fresh cache so newly created resources are
 * included and already removed ones are skipped.
 */
function buildDeletionPlan(guild, session) {
  const activeChannelId = session.channelId;
  const explicitActiveChannel = session.mode === 'specific' && session.selections.has(activeChannelId);

  if (session.mode === 'specific') {
    const chosen = selectedItems(session);
    let plan = chosen.map(item => ({ ...item }));
    if (session.type === 'categories' && session.includeChildren) {
      const childItems = allChildChannels(guild, chosen.map(c => c.id)).map(child => ({
        id: child.id,
        kind: 'channel',
        name: `#${child.name}`,
        typeLabel: channelTypeLabel(child.type),
        isChild: true,
      }));
      plan = [...childItems, ...plan];
    }
    if (explicitActiveChannel) {
      // Delete the active channel last so the interaction can finish first.
      plan = [...plan.filter(i => i.id !== activeChannelId), ...plan.filter(i => i.id === activeChannelId)];
    }
    return { plan, explicitActiveChannel };
  }

  const snapshot = buildSnapshot(guild, session.type, { activeChannelId, includeActiveChannel: false });
  let plan = snapshot.items.map(item => ({ ...item }));
  if (session.type === 'categories' && session.includeChildren) {
    const childItems = allChildChannels(guild, snapshot.items.map(c => c.id)).map(child => ({
      id: child.id,
      kind: 'channel',
      name: `#${child.name}`,
      typeLabel: channelTypeLabel(child.type),
      isChild: true,
    }));
    plan = [...childItems, ...plan];
  }
  return { plan, explicitActiveChannel: false, snapshot };
}

async function deliverCompletion(interaction, session, guild, actor, results) {
  const completionCard = renderCompletionCard({
    ...results,
    guildId: guild?.id || null,
    failureNotes: results.failed.map(f => `${escapeText(f.name, 60)} — ${f.reason}`),
  });
  const payload = payloadFromCard(completionCard);

  if (!results.deleted.some(item => item.id === session.channelId)) {
    try {
      await interaction.editReply(payload);
      return true;
    } catch {
      // fall through
    }
  }
  try {
    await interaction.followUp(payload);
    return true;
  } catch {
    // fall through
  }
  // The panel channel may have been deleted: deliver to the log channel.
  const logged = await sendLogCard(guild, completionCard);
  if (logged) return true;
  // Last resort: DM the acting administrator.
  try {
    const user = await interaction.client.users.fetch(session.userId);
    if (user) {
      await user.send(payload);
      return true;
    }
  } catch {
    // ignore
  }
  return false;
}

async function executeDeletion(interaction, session, viaModal) {
  const guild = session.guild;
  const actorId = session.userId;

  // Acknowledge before any network work: the permission re-check below
  // fetches the member and would otherwise eat into the 3 second window.
  if (!interaction.deferred && !interaction.replied) {
    await ackComponent(interaction);
  }

  // Re-check actor permission immediately before every destructive action.
  let actor;
  try {
    actor = (await guild.members.fetch(actorId)) || guild.members.cache.get(actorId);
  } catch {
    actor = guild.members.cache.get(actorId);
  }
  if (!actor || !hasPermission(actor, PermissionFlagsBits.Administrator)) {
    throw new UserError('You no longer have the Administrator permission required for this cleanup.');
  }
  // Re-read the guild to confirm the bot is still present and permitted.
  if (!guild.members.me) {
    throw new UserError('I am no longer a member of this server.');
  }

  session.busy = true;

  const results = { deleted: [], failed: [], skipped: [] };

  try {
    await interaction.editReply(payloadFromCard(renderProgressCard(session))).catch(() => {});
    await logConfirmation(guild, session, actor, viaModal);

    let planData;
    try {
      planData = buildDeletionPlan(guild, session);
    } catch (error) {
      log.error('Failed to build cleanup plan', error);
      planData = { plan: [], explicitActiveChannel: false };
    }

    const { plan, explicitActiveChannel } = planData;
    const context = {
      activeChannelId: session.channelId,
      explicitActiveChannel,
      actorTag: `${actor.user.username} (${actor.id})`,
    };

    for (const item of plan) {
      if (session.aborted) {
        results.skipped.push({ ...item, reason: 'Operation aborted' });
        continue;
      }
      // eslint-disable-next-line no-await-in-loop
      const outcome = await deleteOne(guild, item, context);
      if (outcome.status === 'deleted') results.deleted.push({ ...item });
      else if (outcome.status === 'failed') results.failed.push({ ...item, reason: outcome.reason });
      else results.skipped.push({ ...item, reason: outcome.reason });
      // Sequential deletion with a small delay to respect rate limits.
      // eslint-disable-next-line no-await-in-loop
      await sleep(DELETE_DELAY_MS);
    }
  } catch (error) {
    log.error('Cleanup execution failed unexpectedly', error);
  } finally {
    session.busy = false;
  }

  cleanupSession(session);

  let delivered = false;
  try {
    delivered = await deliverCompletion(interaction, session, guild, actor, results);
  } catch (error) {
    log.debug('Completion delivery failed', error);
  }
  try {
    await logResults(guild, session, actor, results);
  } catch (error) {
    log.debug('Failed to write cleanup results to log channel', error);
  }
  if (!delivered) {
    log.info('Cleanup finished but completion card could not be delivered', {
      guildId: guild.id,
      deleted: results.deleted.length,
    });
  }
  return results;
}

// ------------------------------------------------------------ interaction handler

/**
 * Send an ephemeral error card. Works whether or not the interaction was
 * already acknowledged (deferUpdate/reply/update).
 */
function deny(interaction, text) {
  const built = card({ type: 'error', title: 'Docke Error', body: text });
  return sendEphemeral(interaction, built);
}

async function respondExpired(interaction) {
  const expiredCard = renderExpiredCard();
  if (interaction.deferred) {
    // Already acknowledged: paint the expired panel in place.
    await finishReply(interaction, expiredCard, { acknowledged: true }).catch(() => {});
    return;
  }
  try {
    if (interaction.isFromMessage && interaction.isFromMessage()) {
      await finishReply(interaction, expiredCard).catch(() => {});
      return;
    }
  } catch {
    // fall through to ephemeral reply
  }
  try {
    if (!interaction.replied && !interaction.deferred) {
      await interaction.reply(payloadFromCard(expiredCard, { ephemeral: true }));
      return;
    }
  } catch {
    // ignore
  }
  await deny(interaction, 'This cleanup panel has expired. Run `.kill` again to start a new session.');
}

async function requireBoundSession(interaction, sessionId) {
  const session = getSession(sessionId);
  if (!session || session.guildId !== interaction.guildId) {
    await respondExpired(interaction);
    return null;
  }
  if (interaction.user.id !== session.userId) {
    await deny(interaction, 'This cleanup panel belongs to another administrator.');
    return null;
  }
  session.expiresAt = Date.now() + PANEL_TTL_MS;
  return session;
}

function isConfirmExpired(session) {
  return session.confirmExpiresAt > 0 && session.confirmExpiresAt <= Date.now();
}

async function handleButton(interaction, { action, rest }) {
  const sessionId = rest[0];

  // 'confirm' and 'confirmall' keep their own acknowledgement flow: confirm
  // defers inside executeDeletion(); confirmall must show a modal, which has
  // to be the first response to the interaction.
  if (action === 'confirm' || action === 'confirmall') {
    const session = await requireBoundSession(interaction, sessionId);
    if (!session) return;
    if (session.busy) {
      await deny(interaction, 'A cleanup operation is already running for this panel.');
      return;
    }
    if (isConfirmExpired(session)) {
      cleanupSession(session);
      await finishReply(interaction, renderExpiredCard());
      return;
    }
    if (action === 'confirm') {
      if (session.mode !== 'specific') {
        await deny(interaction, 'Select resources first.');
        return;
      }
      await executeDeletion(interaction, session, false);
      return;
    }
    if (session.mode !== 'all') {
      await deny(interaction, 'Delete All confirmation is only available in Delete All mode.');
      return;
    }
    await showDeleteAllModal(interaction, session);
    return;
  }

  // Everything else is fast state work: acknowledge first, then repaint.
  const acknowledged = await ackComponent(interaction);
  const session = await requireBoundSession(interaction, sessionId);
  if (!session) return;
  if (session.busy) {
    await finishReply(
      interaction,
      card({ type: 'error', title: 'Docke Error', body: 'A cleanup operation is already running for this panel.' }),
      { acknowledged },
    );
    return;
  }

  if (action === 'cancel') {
    cleanupSession(session);
    await finishReply(interaction, renderCancelledCard(), { acknowledged });
    await logEvent(session.guild, {
      type: 'neutral',
      title: 'Cancelled Cleanup',
      blocks: [
        kvBlock([
          ['Administrator', userLine(interaction.user)],
          ['Resource Type', session.type ? TYPES[session.type].label : 'None'],
        ]),
      ],
    });
    return;
  }

  if (isConfirmExpired(session)) {
    cleanupSession(session);
    await finishReply(interaction, renderExpiredCard(), { acknowledged });
    return;
  }

  if (action === 'back') {
    session.confirmExpiresAt = 0;
    if (session.mode && session.type) {
      session.mode = null;
      session.selections.clear();
      session.stage = 'mode';
      session.snapshot = buildSnapshot(session.guild, session.type, {
        activeChannelId: session.channelId,
        includeActiveChannel: false,
      });
      await finishReply(interaction, renderTypeSelect(session), { acknowledged });
      return;
    }
    session.type = null;
    session.stage = 'type';
    await finishReply(interaction, initialCard(session.id, session.guildId), { acknowledged });
    return;
  }

  if (!session.type || !session.snapshot) {
    await finishReply(
      interaction,
      card({ type: 'error', title: 'Docke Error', body: 'Choose a resource type first.' }),
      { acknowledged },
    );
    return;
  }

  if (action === 'prev' || action === 'next') {
    session.page += action === 'next' ? 1 : -1;
    await finishReply(interaction, renderSelect(session), { acknowledged });
    return;
  }

  if (action === 'preview') {
    if (session.selections.size === 0) {
      await finishReply(
        interaction,
        card({ type: 'error', title: 'Docke Error', body: 'Select at least one resource first.' }),
        { acknowledged },
      );
      return;
    }
    await refreshGuildCache(session.guild);
    session.snapshot = buildSnapshot(session.guild, session.type, {
      activeChannelId: session.channelId,
      includeActiveChannel: session.mode === 'specific',
    });
    const validIds = new Set(session.snapshot.items.map(item => item.id));
    for (const id of [...session.selections]) {
      if (!validIds.has(id)) session.selections.delete(id);
    }
    if (session.selections.size === 0) {
      session.stage = 'select';
      await finishReply(interaction, renderSelect(session), { acknowledged });
      try {
        await interaction.followUp(
          payloadFromCard(
            card({
              type: 'warning',
              title: 'Docke Warning',
              body: 'None of the selected resources can be deleted anymore. Please select resources again.',
            }),
            { ephemeral: true },
          ),
        );
      } catch {
        // follow-up is best-effort
      }
      return;
    }
    session.stage = 'preview';
    session.confirmExpiresAt = Date.now() + CONFIRM_TTL_MS;
    session.actorMember = interaction.member;
    await finishReply(interaction, renderPreview(session, interaction.member), { acknowledged });
    await logPreview(session.guild, session, interaction.member);
    return;
  }

  if (action === 'children') {
    session.includeChildren = !session.includeChildren;
    session.confirmExpiresAt = Date.now() + CONFIRM_TTL_MS;
    await finishReply(interaction, renderPreview(session, interaction.member), { acknowledged });
    return;
  }

  await finishReply(
    interaction,
    card({ type: 'error', title: 'Docke Error', body: 'Unknown cleanup action.' }),
    { acknowledged },
  );
}

async function showDeleteAllModal(interaction, session) {
  session.confirmExpiresAt = Date.now() + CONFIRM_TTL_MS;
  const phrase = phraseFor(session);
  const modal = new ModalBuilder()
    .setCustomId(`kill:modal:${session.id}`)
    .setTitle('Confirm Delete All')
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `This permanently deletes every matching ${TYPES[session.type].one.toLowerCase()} in this category. Type the confirmation phrase exactly to continue.`,
      ),
    )
    .addLabelComponents(
      new LabelBuilder()
        .setLabel(`Type ${phrase} to confirm`)
        .setTextInputComponent(
          new TextInputBuilder()
            .setCustomId('phrase')
            .setStyle(TextInputStyle.Short)
            .setRequired(true)
            .setMaxLength(64)
            .setPlaceholder(phrase),
        ),
    );
  // The modal must be the FIRST response to the interaction, so it opens
  // before the cache refresh below. The snapshot is only read on submit.
  await interaction.showModal(modal);
  try {
    await refreshGuildCache(session.guild);
    session.snapshot = buildSnapshot(session.guild, session.type, {
      activeChannelId: session.channelId,
      includeActiveChannel: false,
    });
  } catch (error) {
    log.debug('Snapshot refresh after Delete All modal failed', error);
  }
}

async function handleSelect(interaction, { action, rest }) {
  const sessionId = rest[0];
  // Acknowledge first: selecting a type or mode refreshes the guild cache,
  // which can take longer than Discord's 3 second response window.
  const acknowledged = await ackComponent(interaction);
  const session = await requireBoundSession(interaction, sessionId);
  if (!session) return;
  if (session.busy) {
    await finishReply(
      interaction,
      card({ type: 'error', title: 'Docke Error', body: 'A cleanup operation is already running for this panel.' }),
      { acknowledged },
    );
    return;
  }

  if (action === 'type') {
    const typeKey = interaction.values[0];
    if (!TYPES[typeKey]) {
      await finishReply(
        interaction,
        card({ type: 'error', title: 'Docke Error', body: 'Unknown resource type.' }),
        { acknowledged },
      );
      return;
    }
    session.type = typeKey;
    session.mode = null;
    session.selections = new Set();
    session.page = 0;
    session.includeChildren = false;
    session.confirmExpiresAt = 0;
    session.stage = 'mode';
    session.actorMember = interaction.member;
    await refreshGuildCache(session.guild);
    session.snapshot = buildSnapshot(session.guild, typeKey, {
      activeChannelId: session.channelId,
      includeActiveChannel: true,
    });
    await finishReply(interaction, renderTypeSelect(session), { acknowledged });
    return;
  }

  if (action === 'mode') {
    if (!session.type) {
      await finishReply(
        interaction,
        card({ type: 'error', title: 'Docke Error', body: 'Select a resource type first.' }),
        { acknowledged },
      );
      return;
    }
    const mode = interaction.values[0];
    if (mode !== 'specific' && mode !== 'all') {
      await finishReply(
        interaction,
        card({ type: 'error', title: 'Docke Error', body: 'Unknown mode.' }),
        { acknowledged },
      );
      return;
    }
    session.mode = mode;
    session.selections = new Set();
    session.page = 0;
    session.includeChildren = false;
    session.confirmExpiresAt = 0;
    session.actorMember = interaction.member;
    await refreshGuildCache(session.guild);
    session.snapshot = buildSnapshot(session.guild, session.type, {
      activeChannelId: session.channelId,
      includeActiveChannel: mode === 'specific',
    });
    if (mode === 'specific') {
      session.stage = 'select';
      await finishReply(interaction, renderSelect(session), { acknowledged });
      return;
    }
    session.stage = 'preview';
    session.confirmExpiresAt = Date.now() + CONFIRM_TTL_MS;
    await finishReply(interaction, renderPreview(session, interaction.member), { acknowledged });
    await logPreview(session.guild, session, interaction.member);
    return;
  }

  if (action === 'select') {
    if (session.stage !== 'select' || session.mode !== 'specific') {
      await finishReply(
        interaction,
        card({ type: 'error', title: 'Docke Error', body: 'This selection is no longer active.' }),
        { acknowledged },
      );
      return;
    }
    const items = session.snapshot?.items || [];
    const start = session.page * PAGE_SIZE;
    const pageIds = new Set(items.slice(start, start + PAGE_SIZE).map(item => item.id));
    const chosen = new Set(interaction.values.filter(value => value !== 'none'));
    for (const id of pageIds) {
      if (chosen.has(id)) session.selections.add(id);
      else session.selections.delete(id);
    }
    await finishReply(interaction, renderSelect(session), { acknowledged });
    return;
  }

  await finishReply(
    interaction,
    card({ type: 'error', title: 'Docke Error', body: 'Unknown cleanup selection.' }),
    { acknowledged },
  );
}

async function handleModal(interaction, { rest }) {
  const sessionId = rest[0];
  // Acknowledge the modal submit first; the checks and the deletion follow.
  const acknowledged = await ackComponent(interaction);
  const session = await requireBoundSession(interaction, sessionId);
  if (!session) return;
  if (session.busy) {
    await finishReply(
      interaction,
      card({ type: 'error', title: 'Docke Error', body: 'A cleanup operation is already running for this panel.' }),
      { acknowledged },
    );
    return;
  }
  if (session.mode !== 'all') {
    await finishReply(
      interaction,
      card({ type: 'error', title: 'Docke Error', body: 'Delete All confirmation is only available in Delete All mode.' }),
      { acknowledged },
    );
    return;
  }
  if (isConfirmExpired(session)) {
    cleanupSession(session);
    await finishReply(interaction, renderExpiredCard(), { acknowledged });
    return;
  }

  let typed = '';
  try {
    typed = interaction.fields.getTextInputValue('phrase');
  } catch {
    typed = '';
  }
  const expected = phraseFor(session);
  if (String(typed).trim().toUpperCase() !== expected.toUpperCase()) {
    const wrong = card({
      type: 'error',
      title: 'Docke Error',
      body: `The confirmation phrase did not match. Nothing was deleted.\n\n**Expected**\n\`${expected}\``,
    });
    // Keep the panel intact: show the mistake as an ephemeral card so the
    // administrator can open the modal again.
    await sendEphemeral(interaction, wrong);
    return;
  }

  await executeDeletion(interaction, session, true);
}

// ------------------------------------------------------------ command entry

async function startCleanup(ctx) {
  const guild = ctx.guild;
  if (!hasPermission(ctx.member, PermissionFlagsBits.Administrator)) {
    throw new UserError('Only administrators can use `.kill`.');
  }
  const active = getActiveSessionForGuild(guild.id);
  if (active) {
    throw new UserError(
      `A cleanup session is already active in this server (<#${active.channelId}>). Finish or cancel it first.`,
    );
  }

  const id = newSessionId();
  const session = {
    id,
    guildId: guild.id,
    guild,
    channelId: ctx.channel.id,
    userId: ctx.author.id,
    messageId: null,
    type: null,
    mode: null,
    stage: 'type',
    page: 0,
    selections: new Set(),
    includeChildren: false,
    snapshot: null,
    busy: false,
    aborted: false,
    createdAt: Date.now(),
    expiresAt: Date.now() + PANEL_TTL_MS,
    confirmExpiresAt: 0,
    actorMember: ctx.member,
  };
  sessions.set(id, session);
  activeByGuild.set(guild.id, id);

  const sent = await ctx.reply(initialCard(id, guild.id));
  if (sent) session.messageId = sent.id;
  await logStarted(guild, session, ctx.member);
}

let sweeperTimer = null;
function startSweeper() {
  if (sweeperTimer) clearInterval(sweeperTimer);
  sweeperTimer = setInterval(() => {
    const now = Date.now();
    for (const session of [...sessions.values()]) {
      if (session.expiresAt <= now && !session.busy) {
        cleanupSession(session);
      }
    }
  }, 60 * 1000);
  if (typeof sweeperTimer.unref === 'function') sweeperTimer.unref();
  return sweeperTimer;
}

registerNamespace('kill', {
  button: handleButton,
  select: handleSelect,
  modal: handleModal,
});

module.exports = {
  startCleanup,
  startSweeper,
  TYPES,
  PANEL_TTL_MS,
  CONFIRM_TTL_MS,
  getActiveSessionForGuild,
  sessions,
  buildSnapshot,
  buildDeletionPlan,
  phraseFor,
  deleteOne,
  // exported for tests
  _internal: {
    renderPreview,
    renderSelect,
    renderTypeSelect,
    initialCard,
    renderCompletionCard,
    cleanupSession,
    handleButton,
    handleSelect,
    handleModal,
  },
};
