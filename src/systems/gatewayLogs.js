'use strict';

/**
 * Gateway event logging (moderation log channel).
 *
 * Logs actions performed by other moderators and bots, enriched with audit log
 * information when the bot can view the audit log. Actions performed by
 * DockeDock's own commands are marked and skipped because those commands write
 * their own detailed log entry.
 */

const { AuditLogEvent, PermissionFlagsBits, ChannelType } = require('discord.js');
const { logEvent, kvBlock, userLine, consumeOwnAction, dedupe } = require('./modlog');
const { escapeText } = require('../utils/ui');
const { hasPermission, channelTypeLabel } = require('../utils/discord');
const { createLogger } = require('../utils/logger');

const log = createLogger('GatewayLogs');

const AUDIT_LOOKUP_WINDOW_MS = 12 * 1000;

/**
 * Try to find a recent audit log entry for a target and action type.
 * Returns { executorId, executorName, reason, entry } or null.
 */
async function findAuditEntry(guild, type, targetId, options = {}) {
  const me = guild.members.me;
  if (!me || !hasPermission(me, PermissionFlagsBits.ViewAuditLog)) return null;
  try {
    const logs = await guild.fetchAuditLogs({ type, limit: 10 });
    if (!logs?.entries) return null;
    const now = Date.now();
    const entry = logs.entries.find(e => {
      if (targetId && e.targetId !== targetId) return false;
      if (entryTooOld(e, now)) return false;
      if (options.filter && !options.filter(e)) return false;
      return true;
    });
    if (!entry) return null;
    let executor = entry.executor || null;
    if (!executor && entry.executorId) {
      executor = await guild.client.users.fetch(entry.executorId).catch(() => null);
    }
    return {
      executorId: entry.executorId || executor?.id || null,
      executor,
      reason: entry.reason || null,
      entry,
    };
  } catch (error) {
    log.debug('Audit log lookup unavailable', error);
    return null;
  }
}

function entryTooOld(entry, now = Date.now()) {
  const ts = entry.createdTimestamp || 0;
  return ts > 0 && now - ts > AUDIT_LOOKUP_WINDOW_MS;
}

function executorText(audit, fallback = 'Unavailable from Discord audit log') {
  if (!audit) return fallback;
  if (audit.executor) return userLine(audit.executor);
  if (audit.executorId) return `<@${audit.executorId}> (${audit.executorId})`;
  return fallback;
}

// ------------------------------------------------------------------- bans

async function onBanAdd(ban) {
  try {
    const guild = ban.guild;
    const user = ban.user;
    if (!guild || !user) return;
    if (consumeOwnAction(guild.id, 'ban', user.id)) return;
    if (dedupe(`ban:${guild.id}:${user.id}`, 5000)) return;

    const audit = await findAuditEntry(guild, AuditLogEvent.MemberBanAdd, user.id);
    await logEvent(guild, {
      type: 'error',
      title: 'Banned Member',
      blocks: [
        kvBlock([
          ['Target', `${escapeText(user.username || 'Unknown', 64)} (${user.id})`],
          ['Moderator', executorText(audit)],
          ['Reason', audit?.reason ? escapeText(audit.reason, 400) : 'No reason provided'],
        ]),
      ],
    });
  } catch (error) {
    log.debug('guildBanAdd logging failed', error);
  }
}

// ------------------------------------------------------------------ kicks

async function onMemberRemove(member) {
  try {
    if (!member?.guild || !member.user || member.user.bot) return;
    const guild = member.guild;
    if (consumeOwnAction(guild.id, 'kick', member.id)) return;

    const audit = await findAuditEntry(guild, AuditLogEvent.MemberKick, member.id);
    if (!audit) return; // A normal leave, not a kick.

    await logEvent(guild, {
      type: 'warning',
      title: 'Kicked Member',
      blocks: [
        kvBlock([
          ['Target', `${escapeText(member.user.username || 'Unknown', 64)} (${member.id})`],
          ['Moderator', executorText(audit)],
          ['Reason', audit.reason ? escapeText(audit.reason, 400) : 'No reason provided'],
        ]),
      ],
    });
  } catch (error) {
    log.debug('guildMemberRemove logging failed', error);
  }
}

// ------------------------------------------------------- roles & timeouts

async function onMemberUpdate(oldMember, newMember) {
  try {
    const guild = newMember.guild;
    if (!guild || !newMember.user || newMember.user.bot) return;

    const oldRoles = new Set(oldMember._roles || []);
    const newRoles = new Set(newMember._roles || []);
    const added = [...newRoles].filter(id => !oldRoles.has(id));
    const removed = [...oldRoles].filter(id => !newRoles.has(id));

    if (added.length || removed.length) {
      if (!consumeOwnAction(guild.id, 'roles', newMember.id)) {
        const audit = await findAuditEntry(guild, AuditLogEvent.MemberRoleUpdate, newMember.id);
        const lines = [];
        for (const id of added) {
          const role = guild.roles.cache.get(id);
          lines.push(`+ ${role ? escapeText(role.name, 80) : '<deleted role>'} \`${id}\``);
        }
        for (const id of removed) {
          const role = guild.roles.cache.get(id);
          lines.push(`- ${role ? escapeText(role.name, 80) : '<deleted role>'} \`${id}\``);
        }
        await logEvent(guild, {
          type: 'neutral',
          title: 'Updated Roles',
          blocks: [
            kvBlock([
              ['Member', `${escapeText(newMember.user.username || 'Unknown', 64)} (${newMember.id})`],
              ['Changes', lines.slice(0, 25).join('\n')],
              ['Moderator', executorText(audit)],
            ]),
          ],
        });
      }
    }

    // Timeout start/end by other moderators or bots.
    const oldTimeout = oldMember.communicationDisabledUntilTimestamp || 0;
    const newTimeout = newMember.communicationDisabledUntilTimestamp || 0;
    const changed = Boolean(oldTimeout) !== Boolean(newTimeout);
    if (changed && !consumeOwnAction(guild.id, 'timeout', newMember.id)) {
      const audit = await findAuditEntry(
        guild,
        AuditLogEvent.MemberUpdate,
        newMember.id,
        { filter: e => (e.changes || []).some(c => c.key === 'communication_disabled_until') },
      );
      if (audit) {
        const nowTimedOut = newTimeout > Date.now();
        await logEvent(guild, {
          type: 'warning',
          title: nowTimedOut ? 'Timed Out Member' : 'Removed Timeout',
          blocks: [
            kvBlock([
              ['Member', `${escapeText(newMember.user.username || 'Unknown', 64)} (${newMember.id})`],
              [
                'Until',
                nowTimedOut ? `<t:${Math.floor(newTimeout / 1000)}:f> (<t:${Math.floor(newTimeout / 1000)}:R>)` : 'Timeout cleared',
              ],
              ['Moderator', executorText(audit)],
              ['Reason', audit.reason ? escapeText(audit.reason, 400) : 'No reason provided'],
            ]),
          ],
        });
      }
    }
  } catch (error) {
    log.debug('guildMemberUpdate logging failed', error);
  }
}

// ---------------------------------------------------------- emojis/stickers

async function onEmojiCreate(emoji) {
  try {
    const guild = emoji.guild;
    if (!guild) return;
    const audit = await findAuditEntry(guild, AuditLogEvent.EmojiCreate, emoji.id);
    const managed = Boolean(emoji.managed);
    const viaIntegration = audit && audit.executorId === guild.client.user?.id;
    await logEvent(guild, {
      type: 'info',
      title: 'Added Emoji',
      blocks: [
        kvBlock([
          ['Emoji', `:${escapeText(emoji.name, 64)}: \`${emoji.id}\``],
          ['Type', managed ? 'Managed emoji' : emoji.animated ? 'Animated emoji' : 'Static emoji'],
          ['Added By', viaIntegration ? 'DockeDock' : executorText(audit)],
        ]),
      ],
      dedupeKey: `emoji-add:${guild.id}:${emoji.id}`,
    });
  } catch (error) {
    log.debug('emojiCreate logging failed', error);
  }
}

async function onEmojiDelete(emoji) {
  try {
    const guild = emoji.guild;
    if (!guild) return;
    if (consumeOwnAction(guild.id, 'emoji', emoji.id)) return;
    const audit = await findAuditEntry(guild, AuditLogEvent.EmojiDelete, emoji.id);
    await logEvent(guild, {
      type: 'warning',
      title: 'Removed Emoji',
      blocks: [
        kvBlock([
          ['Emoji', `:${escapeText(emoji.name, 64)}: \`${emoji.id}\``],
          ['Removed By', executorText(audit)],
        ]),
      ],
      dedupeKey: `emoji-del:${guild.id}:${emoji.id}`,
    });
  } catch (error) {
    log.debug('emojiDelete logging failed', error);
  }
}

async function onStickerCreate(sticker) {
  try {
    const guild = sticker.guild;
    if (!guild) return;
    const audit = await findAuditEntry(guild, AuditLogEvent.StickerCreate, sticker.id);
    await logEvent(guild, {
      type: 'info',
      title: 'Added Sticker',
      blocks: [
        kvBlock([
          ['Sticker', `${escapeText(sticker.name, 64)} \`${sticker.id}\``],
          ['Added By', executorText(audit)],
        ]),
      ],
      dedupeKey: `sticker-add:${guild.id}:${sticker.id}`,
    });
  } catch (error) {
    log.debug('stickerCreate logging failed', error);
  }
}

async function onStickerDelete(sticker) {
  try {
    const guild = sticker.guild;
    if (!guild) return;
    if (consumeOwnAction(guild.id, 'sticker', sticker.id)) return;
    const audit = await findAuditEntry(guild, AuditLogEvent.StickerDelete, sticker.id);
    await logEvent(guild, {
      type: 'warning',
      title: 'Removed Sticker',
      blocks: [
        kvBlock([
          ['Sticker', `${escapeText(sticker.name, 64)} \`${sticker.id}\``],
          ['Removed By', executorText(audit)],
        ]),
      ],
      dedupeKey: `sticker-del:${guild.id}:${sticker.id}`,
    });
  } catch (error) {
    log.debug('stickerDelete logging failed', error);
  }
}

// ------------------------------------------------------- channels & roles

async function onChannelDelete(channel) {
  try {
    const guild = channel.guild;
    if (!guild) return;
    if (consumeOwnAction(guild.id, 'channel', channel.id)) return;
    const audit = await findAuditEntry(guild, AuditLogEvent.ChannelDelete, channel.id);
    await logEvent(guild, {
      type: 'warning',
      title: 'Deleted Channel',
      blocks: [
        kvBlock([
          ['Channel', `#${escapeText(channel.name, 80)} \`${channel.id}\``],
          ['Type', channelTypeLabel(channel.type)],
          ['Deleted By', executorText(audit)],
        ]),
      ],
      dedupeKey: `channel-del:${guild.id}:${channel.id}`,
    });
  } catch (error) {
    log.debug('channelDelete logging failed', error);
  }
}

async function onChannelCreate(channel) {
  try {
    const guild = channel.guild;
    if (!guild) return;
    if (channel.type === ChannelType.GuildCategory) return;
    if (consumeOwnAction(guild.id, 'channel-create', channel.id)) return;
    const audit = await findAuditEntry(guild, AuditLogEvent.ChannelCreate, channel.id);
    await logEvent(guild, {
      type: 'info',
      title: 'Created Channel',
      blocks: [
        kvBlock([
          ['Channel', `#${escapeText(channel.name, 80)} \`${channel.id}\``],
          ['Type', channelTypeLabel(channel.type)],
          ['Created By', executorText(audit)],
        ]),
      ],
      dedupeKey: `channel-add:${guild.id}:${channel.id}`,
    });
  } catch (error) {
    log.debug('channelCreate logging failed', error);
  }
}

async function onRoleCreate(role) {
  try {
    const guild = role.guild;
    if (!guild) return;
    if (role.id === guild.id) return;
    const audit = await findAuditEntry(guild, AuditLogEvent.RoleCreate, role.id);
    await logEvent(guild, {
      type: 'info',
      title: 'Created Role',
      blocks: [
        kvBlock([
          ['Role', `${escapeText(role.name, 80)} \`${role.id}\``],
          ['Created By', executorText(audit)],
        ]),
      ],
      dedupeKey: `role-add:${guild.id}:${role.id}`,
    });
  } catch (error) {
    log.debug('roleCreate logging failed', error);
  }
}

async function onRoleDelete(role) {
  try {
    const guild = role.guild;
    if (!guild) return;
    if (role.id === guild.id) return;
    if (consumeOwnAction(guild.id, 'role', role.id)) return;
    const audit = await findAuditEntry(guild, AuditLogEvent.RoleDelete, role.id);
    await logEvent(guild, {
      type: 'warning',
      title: 'Deleted Role',
      blocks: [
        kvBlock([
          ['Role', `${escapeText(role.name, 80)} \`${role.id}\``],
          ['Deleted By', executorText(audit)],
        ]),
      ],
      dedupeKey: `role-del:${guild.id}:${role.id}`,
    });
  } catch (error) {
    log.debug('roleDelete logging failed', error);
  }
}

// --------------------------------------------------------- bulk deletes

async function onMessageBulkDelete(messages, channel) {
  try {
    if (!channel?.guild || !messages?.size) return;
    const guild = channel.guild;
    if (consumeOwnAction(guild.id, 'bulk-delete', channel.id)) return;
    const audit = await findAuditEntry(guild, AuditLogEvent.MessageBulkDelete, channel.id);
    await logEvent(guild, {
      type: 'warning',
      title: 'Bulk Deleted Messages',
      blocks: [
        kvBlock([
          ['Channel', `<#${channel.id}>`],
          ['Messages', `${messages.size}`],
          ['Moderator', executorText(audit)],
        ]),
      ],
      dedupeKey: `bulk-del:${guild.id}:${channel.id}:${Math.floor(Date.now() / 2000)}`,
    });
  } catch (error) {
    log.debug('messageDeleteBulk logging failed', error);
  }
}

module.exports = {
  findAuditEntry,
  executorText,
  onBanAdd,
  onMemberRemove,
  onMemberUpdate,
  onEmojiCreate,
  onEmojiDelete,
  onStickerCreate,
  onStickerDelete,
  onChannelCreate,
  onChannelDelete,
  onRoleCreate,
  onRoleDelete,
  onMessageBulkDelete,
};
