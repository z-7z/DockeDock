'use strict';

/**
 * Moderation log channel system.
 *
 * Sends branded Components V2 cards to the configured log channel.
 * Logging is best-effort: failures are written to console, never thrown into
 * command flows, and logs are batched slightly to avoid rate limits.
 */

const { ChannelType, PermissionsBitField } = require('discord.js');
const { getLogChannelId } = require('./settings');
const { card, payloadFromCard, escapeText } = require('../utils/ui');
const { createLogger } = require('../utils/logger');

const log = createLogger('ModLog');

const recentEventKeys = new Map(); // simple dedupe for identical events within 10s
const ownActions = new Map(); // `${guildId}:${action}:${targetId}` -> timestamp

/**
 * Mark an action as performed by DockeDock so gateway logging events can skip
 * duplicating a log that the command already wrote.
 */
function markOwnAction(guildId, action, targetId) {
  const key = `${guildId}:${action}:${targetId}`;
  ownActions.set(key, Date.now());
  if (ownActions.size > 1000) {
    const cutoff = Date.now() - 30 * 1000;
    for (const [k, ts] of ownActions) {
      if (ts < cutoff) ownActions.delete(k);
    }
  }
}

/** Returns true when DockeDock performed this action within the last 15 seconds. */
function consumeOwnAction(guildId, action, targetId) {
  const key = `${guildId}:${action}:${targetId}`;
  const ts = ownActions.get(key);
  if (!ts) return false;
  ownActions.delete(key);
  return Date.now() - ts < 15 * 1000;
}

function dedupe(key, windowMs = 10000) {
  const now = Date.now();
  const last = recentEventKeys.get(key);
  if (last && now - last < windowMs) return true;
  recentEventKeys.set(key, now);
  if (recentEventKeys.size > 500) {
    for (const [k, ts] of recentEventKeys) {
      if (now - ts > windowMs) recentEventKeys.delete(k);
    }
  }
  return false;
}

async function resolveLogChannel(guild) {
  if (!guild) return null;
  let channelId = getLogChannelId(guild.id);
  if (!channelId) return null;
  let channel = guild.channels.cache.get(channelId);
  if (!channel) {
    try {
      channel = await guild.channels.fetch(channelId);
    } catch {
      channel = null;
    }
  }
  if (!channel) return null;
  if (!channel.isTextBased || !channel.isTextBased()) return null;
  if (channel.type === ChannelType.GuildVoice || channel.type === ChannelType.GuildStageVoice) return null;
  const me = guild.members.me;
  if (me) {
    const perms = channel.permissionsFor(me);
    if (!perms || !perms.has([PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.SendMessages])) {
      return null;
    }
  }
  return channel;
}

/**
 * Send a log card.
 * @param {Guild} guild
 * @param {object} entry
 * @param {'success'|'error'|'warning'|'info'|'neutral'} [entry.type]
 * @param {string} entry.title
 * @param {string} [entry.body]
 * @param {string[]} [entry.blocks]
 * @param {string} [entry.dedupeKey]
 */
async function logEvent(guild, entry) {
  if (!guild) return false;
  try {
    if (entry.dedupeKey && dedupe(entry.dedupeKey)) return false;
    const channel = await resolveLogChannel(guild);
    if (!channel) return false;
    const built = card({
      type: entry.type || 'neutral',
      title: entry.title || 'Docke Log',
      body: entry.body,
      blocks: entry.blocks,
      timestamp: true,
    });
    await channel.send(payloadFromCard(built));
    return true;
  } catch (error) {
    log.debug('Mod log delivery failed', error);
    return false;
  }
}

/** Rate-limited console + log helper for system events that skip the log channel. */
function eventTitle(type) {
  switch (type) {
    case 'ban':
      return 'Banned Member';
    case 'kick':
      return 'Kicked Member';
    case 'warn':
      return 'Warned Member';
    case 'unwarn':
      return 'Removed Warning';
    case 'timeout':
      return 'Timed Out Member';
    case 'message-delete':
      return 'Deleted Messages';
    case 'role-change':
      return 'Updated Roles';
    case 'emoji':
      return 'Updated Emoji';
    case 'sticker':
      return 'Updated Sticker';
    case 'invite':
      return 'Blocked Invite';
    case 'bot-join':
      return 'Detected Unauthorized Bot';
    case 'nsfw':
      return 'Moderated Image';
    case 'cleanup':
      return 'Cleaned Server';
    case 'config':
      return 'Configuration';
    default:
      return 'Docke Log';
  }
}

function kvBlock(pairs) {
  const parts = [];
  for (const [label, value] of pairs) {
    if (value === undefined || value === null || value === '') continue;
    parts.push(`**${label}**\n${value}`);
  }
  return parts.join('\n');
}

function userLine(user) {
  if (!user) return 'Unknown';
  return `${escapeText(user.username || 'Unknown', 64)} (${user.id})`;
}

module.exports = {
  logEvent,
  resolveLogChannel,
  eventTitle,
  kvBlock,
  userLine,
  dedupe,
  markOwnAction,
  consumeOwnAction,
};
