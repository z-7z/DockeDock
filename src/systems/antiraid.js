'use strict';

/**
 * Anti-raid and unauthorized bot protection.
 *
 * - Per-guild allowlist of trusted bot IDs (SQLite).
 * - Unapproved bots are removed on join when anti-raid is enabled and the bot
 *   has Kick Members plus role hierarchy above the joining bot.
 * - Human members are never kicked by this feature.
 * - Join-spike detection activates a time-limited safe raid mode which raises
 *   the server verification level (when permitted and enabled) and restores it
 *   automatically afterwards. It never kicks humans.
 */

const { PermissionFlagsBits, AuditLogEvent: AuditEvents } = require('discord.js');
const config = require('../config');
const { createLogger } = require('../utils/logger');
const {
  isAntiraidEnabled,
  getRaidModeUntil,
  setRaidModeUntil,
  getJoinRateLimit,
  getSetting,
  setSetting,
} = require('./settings');
const { logEvent, kvBlock } = require('./modlog');
const { escapeText } = require('../utils/ui');
const {
  isTrustedBot,
  listTrustedBots,
  addTrustedBot,
  removeTrustedBot,
} = require('../utils/db');
const { hasPermission, botAbove } = require('../utils/discord');

const log = createLogger('AntiRaid');

const JOIN_WINDOW_MS = 60 * 1000;
const joinTracker = new Map(); // guildId -> [timestamps]
const raidLevelKeys = {
  previous: 'raid_mode_previous_verification',
  changed: 'raid_mode_changed_verification',
};

function recordJoin(guildId) {
  const now = Date.now();
  const cutoff = now - JOIN_WINDOW_MS;
  let list = joinTracker.get(guildId);
  if (!list) {
    list = [];
    joinTracker.set(guildId, list);
  }
  while (list.length && list[0] < cutoff) list.shift();
  list.push(now);
  if (joinTracker.size > 1000) {
    for (const [id, entries] of joinTracker) {
      if (!entries.length || entries[entries.length - 1] < cutoff) joinTracker.delete(id);
    }
  }
  return list.length;
}

function clearJoinTracker(guildId) {
  joinTracker.delete(guildId);
}

async function fetchInviter(guild, botId) {
  try {
    const logs = await guild.fetchAuditLogs({ type: AuditEvents.BotAdd, limit: 10 });
    if (!logs?.entries) return null;
    const entry = logs.entries.find(e => e.targetId === botId);
    if (!entry) return null;
    const executor = entry.executor || (entry.executorId ? await guild.client.users.fetch(entry.executorId).catch(() => null) : null);
    return {
      id: entry.executorId || executor?.id || null,
      username: executor?.username || null,
      createdAt: entry.createdTimestamp || null,
    };
  } catch (error) {
    // Discord may not expose audit log access or the entry yet.
    log.debug('Could not read bot inviter from audit log', error);
    return null;
  }
}

async function handleBotJoin(member) {
  const guild = member.guild;
  const bot = member.user;
  if (!bot?.bot) return { action: 'human' };
  if (bot.id === guild.client.user?.id) return { action: 'self' };
  if (!isAntiraidEnabled(guild.id)) return { action: 'disabled' };
  if (isTrustedBot(guild.id, bot.id)) return { action: 'trusted' };

  const inviter = await fetchInviter(guild, bot.id);
  const me = guild.members.me;

  let actionTaken = 'none';
  let reason = '';

  if (!me) {
    actionTaken = 'none';
    reason = 'Bot is not cached in this server';
  } else if (!hasPermission(me, PermissionFlagsBits.KickMembers)) {
    actionTaken = 'none';
    reason = 'I do not have Kick Members';
  } else if (!botAbove(guild, member)) {
    actionTaken = 'none';
    reason = 'The bot is at or above my highest role';
  } else {
    try {
      await member.kick(`DockeDock anti-raid: unauthorized bot (${bot.username})`);
      actionTaken = 'kicked';
    } catch (error) {
      actionTaken = 'failed';
      reason = error?.message ? 'Discord rejected the kick' : 'Unknown error';
      log.warn('Failed to remove unauthorized bot', error);
    }
  }

  await logEvent(guild, {
    type: 'warning',
    title: 'Detected Unauthorized Bot',
    blocks: [
      kvBlock([
        ['Bot', `${escapeText(bot.username, 64)} (${bot.id})`],
        ['Account Created', `<t:${Math.floor((bot.createdTimestamp || Date.now()) / 1000)}:f>`],
        ['Inviter', inviter?.id ? `${escapeText(inviter.username || 'Unknown', 64)} (${inviter.id})` : 'Unavailable from Discord audit log'],
        ['Action', actionTaken === 'kicked' ? 'Removed from the server' : actionTaken === 'failed' ? 'Removal failed' : 'No action taken'],
        ['Reason', reason || undefined],
      ]),
    ],
    dedupeKey: `botjoin:${guild.id}:${bot.id}`,
  });

  return { action: actionTaken, reason, inviter };
}

async function handleHumanJoin(member) {
  const guild = member.guild;
  if (!isAntiraidEnabled(guild.id)) return;
  const count = recordJoin(guild.id);
  const limit = getJoinRateLimit(guild.id);

  if (count >= limit && !(getRaidModeUntil(guild.id) > Date.now())) {
    await activateRaidMode(guild, count, limit);
  }
}

async function activateRaidMode(guild, count, limit) {
  const until = Date.now() + config.raidModeMinutes * 60 * 1000;
  setRaidModeUntil(guild.id, until);

  // Optionally raise verification level temporarily.
  let raised = false;
  const raidLevelEnabled = getSetting(guild.id, 'raid_mode_raise_verification', true) !== false;
  const me = guild.members.me;
  if (raidLevelEnabled && me && hasPermission(me, PermissionFlagsBits.ManageGuild)) {
    const current = guild.verificationLevel;
    if (typeof current === 'number' && current < 3) {
      try {
        await guild.setVerificationLevel(3, 'DockeDock raid mode: temporary verification increase');
        raised = true;
        setSetting(guild.id, raidLevelKeys.previous, current);
        setSetting(guild.id, raidLevelKeys.changed, true);
      } catch (error) {
        log.warn('Could not raise verification level during raid mode', error);
      }
    }
  }

  log.warn('Join spike detected; raid mode activated', { guildId: guild.id, count, limit });

  await logEvent(guild, {
    type: 'warning',
    title: 'Activated Raid Mode',
    blocks: [
      kvBlock([
        ['Joins In Last Minute', `${count}`],
        ['Threshold', `${limit} per minute`],
        ['Raid Mode Until', `<t:${Math.floor(until / 1000)}:R>`],
        ['Verification Level', raised ? 'Temporarily raised to High (restored automatically)' : 'Unchanged'],
      ]),
      '-# Anti-raid automatically removes unauthorized bots. Human members are never kicked by this feature.',
    ],
    dedupeKey: `raidmode:${guild.id}:${Math.floor(Date.now() / 60000)}`,
  });
}

async function restoreRaidMode(guild) {
  setRaidModeUntil(guild.id, 0);
  clearJoinTracker(guild.id);

  const changed = getSetting(guild.id, raidLevelKeys.changed, false) === true;
  const previous = getSetting(guild.id, raidLevelKeys.previous, null);
  setSetting(guild.id, raidLevelKeys.changed, false);
  setSetting(guild.id, raidLevelKeys.previous, null);

  let restored = false;
  if (changed && typeof previous === 'number') {
    const me = guild.members.me;
    if (me && hasPermission(me, PermissionFlagsBits.ManageGuild)) {
      try {
        await guild.setVerificationLevel(previous, 'DockeDock raid mode ended: restoring verification level');
        restored = true;
      } catch (error) {
        log.warn('Could not restore verification level after raid mode', error);
      }
    }
  }

  await logEvent(guild, {
    type: 'success',
    title: 'Ended Raid Mode',
    blocks: [kvBlock([['Verification Level', restored ? 'Restored to previous setting' : 'No change needed']])],
    dedupeKey: `raidmode-end:${guild.id}:${Math.floor(Date.now() / 60000)}`,
  });
}

/** Periodically check whether raid mode has expired for any cached guild. */
let raidWatcherTimer = null;
function startRaidExpiryWatcher(client) {
  if (raidWatcherTimer) clearInterval(raidWatcherTimer);
  raidWatcherTimer = setInterval(async () => {
    for (const guild of client.guilds.cache.values()) {
      const until = getRaidModeUntil(guild.id);
      if (until > 0 && until <= Date.now()) {
        try {
          // eslint-disable-next-line no-await-in-loop
          await restoreRaidMode(guild);
        } catch (error) {
          log.warn('Raid mode restore failed', error);
        }
      }
    }
  }, 30 * 1000);
  if (typeof raidWatcherTimer.unref === 'function') raidWatcherTimer.unref();
  return raidWatcherTimer;
}

// ------------------------------------------------------------ allowlist API

function allowBot(guildId, botId, addedBy) {
  return addTrustedBot(guildId, botId, addedBy);
}

function removeAllowedBot(guildId, botId) {
  return removeTrustedBot(guildId, botId);
}

function listAllowedBots(guildId) {
  return listTrustedBots(guildId);
}

async function handleMemberAdd(member) {
  try {
    if (!member?.guild || !member.user) return;
    if (member.user.bot) {
      await handleBotJoin(member);
      return;
    }
    await handleHumanJoin(member);
  } catch (error) {
    log.error('guildMemberAdd handler failed', error);
  }
}

module.exports = {
  handleMemberAdd,
  handleBotJoin,
  handleHumanJoin,
  activateRaidMode,
  restoreRaidMode,
  startRaidExpiryWatcher,
  allowBot,
  removeAllowedBot,
  listAllowedBots,
  recordJoin,
  clearJoinTracker,
};
