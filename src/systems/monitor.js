'use strict';

/**
 * Owner-controlled security watch for a specific member.
 *
 * Discord's Guild Audit Log Entry Create gateway event is the source of truth;
 * we do not infer an actor from a delayed audit-log lookup. High-risk actions
 * by a watched member trigger an owner alert and removal of that member's
 * explicitly guarded roles plus any dangerous roles they currently hold (as
 * long as the bot can manage them). Added privileged roles on a watched member
 * are also removed and reported, whoever assigned them.
 */

const { AuditLogEvent, PermissionFlagsBits, ChannelType } = require('discord.js');
const { createLogger } = require('../utils/logger');
const { card, escapeText, kvLines, payloadFromCard } = require('../utils/ui');
const { resolveChannel, resolveMember } = require('../utils/discord');
const { logEvent, kvBlock } = require('./modlog');
const { getMonitoredMembers, setMonitoredMembers, getMonitorAlertChannelId } = require('./settings');

const log = createLogger('Monitor');
const MAX_MONITORED_MEMBERS = 100;
const MAX_GUARDED_ROLES = 25;
const SEEN_AUDIT_ENTRY_LIMIT = 5000;
const seenEntries = new Set();

const HIGH_RISK_PERMISSIONS = [
  PermissionFlagsBits.Administrator,
  PermissionFlagsBits.ManageGuild,
  PermissionFlagsBits.ManageRoles,
  PermissionFlagsBits.ManageChannels,
  PermissionFlagsBits.ManageWebhooks,
  PermissionFlagsBits.ManageMessages,
  PermissionFlagsBits.MentionEveryone,
  PermissionFlagsBits.KickMembers,
  PermissionFlagsBits.BanMembers,
  PermissionFlagsBits.ModerateMembers,
  PermissionFlagsBits.ManageEvents,
  PermissionFlagsBits.ManageGuildExpressions,
  PermissionFlagsBits.ManageThreads,
  PermissionFlagsBits.ManageNicknames,
  PermissionFlagsBits.MuteMembers,
  PermissionFlagsBits.DeafenMembers,
  PermissionFlagsBits.MoveMembers,
];

const ACTION_LABELS = new Map([
  [AuditLogEvent.BotAdd, 'Added a bot to the server'],
  [AuditLogEvent.MemberBanAdd, 'Banned a member'],
  [AuditLogEvent.MemberKick, 'Kicked a member'],
  [AuditLogEvent.MemberPrune, 'Started a member prune'],
  [AuditLogEvent.MemberRoleUpdate, 'Changed a member’s roles'],
  [AuditLogEvent.MemberUpdate, 'Changed a member’s account settings'],
  [AuditLogEvent.MemberMove, 'Moved members between voice channels'],
  [AuditLogEvent.MemberDisconnect, 'Disconnected members from voice'],
  [AuditLogEvent.MessageDelete, 'Deleted a message'],
  [AuditLogEvent.ChannelCreate, 'Created a channel'],
  [AuditLogEvent.ThreadCreate, 'Created a thread'],
  [AuditLogEvent.ThreadUpdate, 'Changed a thread'],
  [AuditLogEvent.ThreadDelete, 'Deleted a thread'],
  [AuditLogEvent.StageInstanceCreate, 'Started a stage event'],
  [AuditLogEvent.StageInstanceUpdate, 'Changed a stage event'],
  [AuditLogEvent.StageInstanceDelete, 'Ended a stage event'],
  [AuditLogEvent.GuildScheduledEventCreate, 'Created a scheduled event'],
  [AuditLogEvent.GuildScheduledEventUpdate, 'Changed a scheduled event'],
  [AuditLogEvent.GuildScheduledEventDelete, 'Deleted a scheduled event'],
  [AuditLogEvent.ApplicationCommandPermissionUpdate, 'Changed application command permissions'],
  [AuditLogEvent.EmojiCreate, 'Added a server emoji'],
  [AuditLogEvent.EmojiUpdate, 'Changed a server emoji'],
  [AuditLogEvent.EmojiDelete, 'Deleted a server emoji'],
  [AuditLogEvent.StickerCreate, 'Added a server sticker'],
  [AuditLogEvent.StickerUpdate, 'Changed a server sticker'],
  [AuditLogEvent.StickerDelete, 'Deleted a server sticker'],
  [AuditLogEvent.ChannelDelete, 'Deleted a channel'],
  [AuditLogEvent.ChannelUpdate, 'Changed a channel'],
  [AuditLogEvent.ChannelOverwriteCreate, 'Added channel permission overrides'],
  [AuditLogEvent.ChannelOverwriteUpdate, 'Changed channel permission overrides'],
  [AuditLogEvent.ChannelOverwriteDelete, 'Removed channel permission overrides'],
  [AuditLogEvent.RoleCreate, 'Created a role'],
  [AuditLogEvent.RoleDelete, 'Deleted a role'],
  [AuditLogEvent.RoleUpdate, 'Changed a role or its permissions'],
  [AuditLogEvent.WebhookCreate, 'Created a webhook'],
  [AuditLogEvent.WebhookUpdate, 'Changed a webhook'],
  [AuditLogEvent.WebhookDelete, 'Deleted a webhook'],
  [AuditLogEvent.IntegrationCreate, 'Added an integration'],
  [AuditLogEvent.IntegrationUpdate, 'Changed an integration'],
  [AuditLogEvent.IntegrationDelete, 'Removed an integration'],
  [AuditLogEvent.GuildUpdate, 'Changed server settings'],
  [AuditLogEvent.MessageBulkDelete, 'Bulk-deleted messages'],
  [AuditLogEvent.InviteCreate, 'Created a server invite'],
  [AuditLogEvent.InviteDelete, 'Deleted a server invite'],
  [AuditLogEvent.AutoModerationRuleCreate, 'Created an AutoMod rule'],
  [AuditLogEvent.AutoModerationRuleUpdate, 'Changed an AutoMod rule'],
  [AuditLogEvent.AutoModerationRuleDelete, 'Deleted an AutoMod rule'],
].filter(([action]) => action !== undefined));

function isHighRiskRole(role) {
  if (!role || role.managed || !role.permissions) return false;
  try {
    return HIGH_RISK_PERMISSIONS.some(permission => permission !== undefined && role.permissions.has(permission));
  } catch {
    return false;
  }
}

function currentHighRiskRoleIds(member) {
  return [...(member?.roles?.cache?.values?.() || [])]
    .filter(role => role && role.id !== member.guild?.id && isHighRiskRole(role))
    .map(role => role.id);
}

function monitorHelpCard(guild) {
  return card({
    type: 'info',
    title: 'Docke Member Monitor',
    icon: 'shield',
    iconGuild: guild.id,
    body: '> Watch a member’s high-impact server actions and alert the server owner.',
    blocks: [
      kvLines([
        ['Monitor Member', '`.monit @member [@role]`'],
        ['View Watchlist', '`.monit list` or `.monit status`'],
        ['Stop Watching', '`.monit remove @member`'],
        ['Clear Watchlist', '`.monit off`'],
        ['Alert Channel', '`.monit channel #staff-alerts` or `.monit channel off`'],
      ]),
      'Watches bot additions, bans, kicks, channel/role changes and deletion, permission overrides, webhooks, integrations, AutoMod changes, invite changes, bulk deletes and other sensitive actions. If a watched member triggers an alert, Docke removes their guarded/high-risk roles when it has hierarchy to do so, then notifies the owner.',
      '-# Only the server owner can configure this monitor. The bot needs **View Audit Log** and **Manage Roles**.',
    ],
    timestamp: true,
  });
}

function buildMonitorStatusCard(guild) {
  const monitors = getMonitoredMembers(guild.id);
  const channelId = getMonitorAlertChannelId(guild.id);
  const rows = monitors.slice(0, 15).map((item, index) => {
    const member = guild.members?.cache?.get?.(item.memberId);
    const name = member?.user?.username || item.username || 'Unknown member';
    const guarded = item.guardedRoleIds?.length || 0;
    return `${index + 1}. <@${item.memberId}> — **${escapeText(name, 64)}** · ${guarded} guarded role${guarded === 1 ? '' : 's'}`;
  });
  if (monitors.length > 15) rows.push(`…and ${monitors.length - 15} more.`);
  return card({
    type: 'info',
    title: 'Docke Member Monitor',
    icon: 'shield',
    iconGuild: guild.id,
    body: monitors.length
      ? `> **${monitors.length}** member${monitors.length === 1 ? ' is' : 's are'} being monitored.`
      : '> No members are being monitored.',
    blocks: [
      kvLines([
        ['Owner Alerts', channelId ? `<#${channelId}> and the owner’s DMs` : 'Owner’s DMs'],
        ['Actions', `${ACTION_LABELS.size} high-impact audit-log actions`],
      ]),
      ...(rows.length ? [rows.join('\n')] : []),
      '-# `.monit @member [@role]` starts monitoring • `.monit remove @member` stops it • `.monit channel #channel` pings the owner in a private staff channel.',
    ],
    timestamp: true,
  });
}

function canBotManageRole(guild, role) {
  if (!role || role.id === guild.id || role.managed) return false;
  const me = guild.members?.me;
  if (!me?.permissions?.has?.(PermissionFlagsBits.ManageRoles)) return false;
  const highest = me.roles?.highest;
  if (highest?.comparePositionTo) return highest.comparePositionTo(role) > 0;
  if (typeof highest?.position === 'number' && typeof role.position === 'number') return highest.position > role.position;
  return false;
}

function canPostAlertIn(channel, guild) {
  if (!channel || channel.type === ChannelType.GuildVoice || channel.type === ChannelType.GuildStageVoice) return false;
  if (!channel.isTextBased?.() || channel.isThread?.()) return false;
  const perms = channel.permissionsFor?.(guild.members?.me);
  return Boolean(perms?.has?.([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages]));
}

async function registerMonitoredMember(guild, member, explicitRole = null) {
  if (!guild || !member || member.user?.bot || member.id === guild.ownerId) {
    throw new Error('Choose a human member other than the server owner.');
  }
  const monitors = getMonitoredMembers(guild.id);
  const existing = monitors.find(item => item.memberId === member.id);
  if (!existing && monitors.length >= MAX_MONITORED_MEMBERS) {
    throw new Error(`This server already has the maximum of ${MAX_MONITORED_MEMBERS} monitored members.`);
  }
  const roleIds = new Set([...(existing?.guardedRoleIds || []), ...currentHighRiskRoleIds(member)]);
  if (explicitRole) {
    if (explicitRole.id === guild.id || explicitRole.managed) throw new Error('That role cannot be guarded.');
    if (!member.roles?.cache?.has?.(explicitRole.id)) throw new Error('The selected member must already have that role.');
    if (!canBotManageRole(guild, explicitRole)) throw new Error('I cannot remove that role. Move my highest role above it and grant me **Manage Roles**.');
    roleIds.add(explicitRole.id);
  }
  if (roleIds.size > MAX_GUARDED_ROLES) throw new Error(`A member can have at most ${MAX_GUARDED_ROLES} guarded roles.`);
  const record = {
    memberId: member.id,
    username: member.user?.username || member.displayName || 'Unknown member',
    monitoredAt: existing?.monitoredAt || Date.now(),
    guardedRoleIds: [...roleIds],
  };
  const next = existing
    ? monitors.map(item => item.memberId === member.id ? record : item)
    : [...monitors, record];
  setMonitoredMembers(guild.id, next);
  return { record, added: !existing };
}

function removeMonitoredMember(guildId, memberId) {
  const monitors = getMonitoredMembers(guildId);
  const next = monitors.filter(item => item.memberId !== memberId);
  if (next.length === monitors.length) return false;
  setMonitoredMembers(guildId, next);
  return true;
}

function clearMonitoredMembers(guildId) {
  setMonitoredMembers(guildId, []);
}

function changedRoleIds(entry, key) {
  const change = (entry.changes || []).find(item => item.key === key);
  const values = change?.new || change?.old || [];
  if (!Array.isArray(values)) return [];
  return values.map(value => typeof value === 'string' ? value : value?.id).filter(id => /^\d{15,25}$/.test(String(id || '')));
}

function actionTargetText(guild, entry) {
  const targetId = entry.targetId || entry.target?.id;
  if (!targetId) return 'No target recorded';
  const member = guild.members?.cache?.get?.(targetId);
  const role = guild.roles?.cache?.get?.(targetId);
  const channel = guild.channels?.cache?.get?.(targetId);
  if (member) return `${escapeText(member.user?.username || member.displayName, 80)} (<@${targetId}>)`;
  if (role) return `${escapeText(role.name, 80)} (<@&${targetId}>)`;
  if (channel) return `#${escapeText(channel.name, 80)} (<#${targetId}>)`;
  return `ID \`${targetId}\``;
}

function isRecentEnough(record, entry) {
  const timestamp = Number(entry.createdTimestamp || entry.createdAt?.getTime?.() || Date.now());
  return timestamp >= (record.monitoredAt || 0) - 5000;
}

async function removeGuardedRoles(guild, record, memberOverride = null) {
  const member = memberOverride || await resolveMember(guild, record.memberId);
  if (!member) return { removed: [], skipped: ['Member is no longer in the server.'] };
  const roleCache = guild.roles?.cache;
  const guarded = new Set(record.guardedRoleIds || []);
  const roles = [...(member.roles?.cache?.values?.() || [])]
    .filter(role => role && role.id !== guild.id && !role.managed && (guarded.has(role.id) || isHighRiskRole(role)));
  const removed = [];
  const skipped = [];
  for (const role of roles) {
    if (!canBotManageRole(guild, role)) {
      skipped.push(`${role.name} (above my role or missing Manage Roles)`);
      continue;
    }
    try {
      await member.roles.remove(role.id, 'DockeDock security monitor: owner alert triggered');
      removed.push(role.name || role.id);
    } catch (error) {
      log.warn(`Could not remove guarded role ${role.id} from monitored member ${member.id}`, error);
      skipped.push(`${role.name || role.id} (${error.code || 'Discord error'})`);
    }
  }
  // Keep a cache lookup available for role names if the roles collection is not hydrated.
  void roleCache;
  return { removed, skipped };
}

function buildAlertCard(guild, record, entry, reason, roleResult, { includeOwnerPing = true } = {}) {
  const owner = guild.ownerId;
  const actorId = entry.executorId || entry.executor?.id || record.memberId;
  const action = ACTION_LABELS.get(entry.action) || 'Performed a sensitive server action';
  const ownerLine = includeOwnerPing && owner ? `<@${owner}> — ` : '';
  const roleLines = roleResult.removed.length
    ? `Removed: ${roleResult.removed.map(name => `**${escapeText(name, 80)}**`).join(', ')}`
    : 'No guarded role could be removed.';
  const blocks = [
    kvLines([
      ['Monitored Member', `<@${record.memberId}> (${escapeText(record.username, 80)})`],
      ['Audit Action', action],
      ['Audit Target', actionTargetText(guild, entry)],
      ['Reason', entry.reason ? escapeText(entry.reason, 300) : 'No reason recorded'],
      ['Roles Removed', roleLines],
      ...(roleResult.skipped.length ? [['Roles Not Removed', roleResult.skipped.map(item => escapeText(item, 120)).join(', ')]] : []),
    ]),
    `Action details: ${escapeText(reason, 500)}`,
    `Audit entry: \`${String(entry.id || 'unknown').slice(0, 40)}\` · Actor: <@${actorId}>`,
  ];
  return card({
    type: 'error',
    title: 'Docke Security Monitor Alert',
    icon: 'warning',
    iconGuild: guild.id,
    body: `> ${ownerLine}A monitored account performed a sensitive action in **${escapeText(guild.name, 100)}**.`,
    blocks,
    timestamp: true,
  });
}

async function notifyOwner(guild, record, entry, reason, roleResult) {
  const ownerId = guild.ownerId;
  if (!ownerId) return { channelSent: false, dmSent: false };
  const channelId = getMonitorAlertChannelId(guild.id);
  let channelSent = false;
  if (channelId) {
    const channel = await resolveChannel(guild, channelId);
    if (canPostAlertIn(channel, guild)) {
      try {
        const payload = payloadFromCard(buildAlertCard(guild, record, entry, reason, roleResult));
        payload.allowedMentions = { parse: [], users: [ownerId], roles: [], repliedUser: false };
        await channel.send(payload);
        channelSent = true;
      } catch (error) {
        log.warn(`Could not send monitor alert to channel ${channelId}`, error);
      }
    }
  }
  let dmSent = false;
  try {
    const owner = await guild.client.users.fetch(ownerId);
    if (owner?.send) {
      const payload = payloadFromCard(buildAlertCard(guild, record, entry, reason, roleResult, { includeOwnerPing: false }));
      await owner.send(payload);
      dmSent = true;
    }
  } catch (error) {
    log.debug(`Could not DM server owner ${ownerId} about monitor alert`, error);
  }
  if (!channelSent && !dmSent) log.error(`Monitor alert delivery failed for guild ${guild.id}; no owner alert channel or DM was available.`);
  return { channelSent, dmSent };
}

async function onAuditLogEntryCreate(entry, guild) {
  try {
    if (!entry || !guild || !entry.executorId) return false;
    const monitors = getMonitoredMembers(guild.id);
    if (!monitors.length) return false;
    if (entry.id && seenEntries.has(entry.id)) return false;

    const label = ACTION_LABELS.get(entry.action);
    const watchedActor = monitors.find(record => record.memberId === entry.executorId && isRecentEnough(record, entry));
    const targetMonitor = entry.action === AuditLogEvent.MemberRoleUpdate
      ? monitors.find(record => record.memberId === (entry.targetId || entry.target?.id) && isRecentEnough(record, entry))
      : null;
    let record = watchedActor && label ? watchedActor : null;
    let reason = label;
    let memberOverride = null;

    // If another moderator assigns a dangerous role to a watched member, strip
    // it and alert the owner too. Ordinary role changes do not cause alerts.
    if (targetMonitor) {
      const addedIds = changedRoleIds(entry, '$add');
      const addedRoles = addedIds.map(id => guild.roles?.cache?.get?.(id)).filter(Boolean);
      const dangerousAdded = addedRoles.filter(isHighRiskRole);
      const trackedAdded = addedIds.filter(id => targetMonitor.guardedRoleIds.includes(id));
      if (dangerousAdded.length || trackedAdded.length) {
        record = targetMonitor;
        const roleNames = [...new Set([
          ...dangerousAdded.map(role => role.name),
          ...trackedAdded.map(id => guild.roles.cache.get(id)?.name || id),
        ])].map(name => escapeText(name, 80)).join(', ');
        reason = `A guarded or high-risk role was assigned to the monitored member: ${roleNames}.`;
        memberOverride = await resolveMember(guild, targetMonitor.memberId);
      }
    }
    if (!record) return false;

    if (entry.id) {
      seenEntries.add(entry.id);
      if (seenEntries.size > SEEN_AUDIT_ENTRY_LIMIT) seenEntries.clear();
    }
    const roles = await removeGuardedRoles(guild, record, memberOverride);
    await notifyOwner(guild, record, entry, reason || 'A watched account changed a server setting.', roles);
    await logEvent(guild, {
      type: 'error',
      title: 'Triggered Security Monitor',
      blocks: [kvBlock([
        ['Monitored Member', `<@${record.memberId}>`],
        ['Action', reason || label],
        ['Roles Removed', roles.removed.join(', ') || 'None'],
      ])],
      dedupeKey: entry.id ? `monitor:${entry.id}` : undefined,
    });
    return true;
  } catch (error) {
    log.error('Audit-log monitor handler failed', error);
    return false;
  }
}

module.exports = {
  MAX_MONITORED_MEMBERS,
  MAX_GUARDED_ROLES,
  HIGH_RISK_PERMISSIONS,
  ACTION_LABELS,
  isHighRiskRole,
  currentHighRiskRoleIds,
  canBotManageRole,
  monitorHelpCard,
  buildMonitorStatusCard,
  registerMonitoredMember,
  removeMonitoredMember,
  clearMonitoredMembers,
  removeGuardedRoles,
  buildAlertCard,
  notifyOwner,
  onAuditLogEntryCreate,
};
