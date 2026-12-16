'use strict';

/**
 * Per-guild configuration wrapper over the SQLite settings table.
 * Every getter is defensive: a database error yields the fallback value.
 */

const { safeDb } = require('../utils/db');

const KEYS = {
  LOG_CHANNEL: 'log_channel_id',
  AUTOMODE: 'automode',
  NSFW_MODERATION: 'nsfw_moderation',
  NSFW_REVIEW_CHANNEL: 'nsfw_review_channel_id',
  ANTIRAID: 'antiraid',
  RAID_MODE_UNTIL: 'raid_mode_until',
  JOINS_PER_MINUTE_LIMIT: 'joins_per_minute_limit',
  PREFIX_OVERRIDE: 'prefix_override',
  KILL_DELETE_CHILDREN: 'kill_delete_children',
  STEAL_FORMAT: 'steal_name_format',
  TRAP_SPAM_ENABLED: 'trap_spam_enabled',
  TRAP_SPAM_CHANNEL: 'trap_spam_channel_id',
  TRAP_SPAM_NAME: 'trap_spam_name',
  TRAP_SPAM_ACTIVATED: 'trap_spam_activated_at',
  TRAP_SPAM_WARNING_MSG: 'trap_spam_warning_message',
  TRAP_MRBEST_ENABLED: 'trap_mrbest_enabled',
  TRAP_HACKERS_ENABLED: 'trap_hackers_enabled',
  TRAP_HACKERS_DURATION: 'trap_hackers_duration_seconds',
  WELCOME_CHANNEL: 'welcome_channel_id',
  WELCOME_MESSAGE: 'welcome_message',
  // v2.0
  LEAVE_CHANNEL: 'leave_channel_id',
  LEAVE_MESSAGE: 'leave_message',
  AUTOROLE_IDS: 'autorole_ids',
  SELFROLES: 'self_roles',
  VERIFY_ROLE: 'verify_role_id',
  VERIFY_REMOVE_ROLE: 'verify_remove_role_id',
  VERIFY_CHANNEL: 'verify_channel_id',
  VERIFY_MESSAGE: 'verify_message_id',
  MONITORED_MEMBERS: 'monitored_member_guards',
  MONITOR_ALERT_CHANNEL: 'monitor_alert_channel_id',
};

function getSetting(guildId, key, fallback = null) {
  return safeDb(db => db.getSetting(guildId, key, fallback), fallback);
}

function setSetting(guildId, key, value) {
  return safeDb(db => {
    db.setSetting(guildId, key, value);
    return true;
  }, false);
}

function getLogChannelId(guildId) {
  return getSetting(guildId, KEYS.LOG_CHANNEL, null);
}

function setLogChannelId(guildId, channelId) {
  return setSetting(guildId, KEYS.LOG_CHANNEL, channelId);
}

function isAutomodeEnabled(guildId) {
  return getSetting(guildId, KEYS.AUTOMODE, false) === true;
}

function setAutomode(guildId, enabled) {
  return setSetting(guildId, KEYS.AUTOMODE, Boolean(enabled));
}

function isNsfwModerationEnabled(guildId) {
  return getSetting(guildId, KEYS.NSFW_MODERATION, false) === true;
}

function setNsfwModeration(guildId, enabled) {
  return setSetting(guildId, KEYS.NSFW_MODERATION, Boolean(enabled));
}

function getNsfwReviewChannelId(guildId) {
  return getSetting(guildId, KEYS.NSFW_REVIEW_CHANNEL, null);
}

function setNsfwReviewChannelId(guildId, channelId) {
  return setSetting(guildId, KEYS.NSFW_REVIEW_CHANNEL, channelId);
}

function isAntiraidEnabled(guildId) {
  return getSetting(guildId, KEYS.ANTIRAID, false) === true;
}

function setAntiraid(guildId, enabled) {
  return setSetting(guildId, KEYS.ANTIRAID, Boolean(enabled));
}

function getRaidModeUntil(guildId) {
  const value = getSetting(guildId, KEYS.RAID_MODE_UNTIL, 0);
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function setRaidModeUntil(guildId, untilMs) {
  return setSetting(guildId, KEYS.RAID_MODE_UNTIL, Number(untilMs) || 0);
}

function isRaidModeActive(guildId) {
  return getRaidModeUntil(guildId) > Date.now();
}

function getJoinRateLimit(guildId) {
  const value = getSetting(guildId, KEYS.JOINS_PER_MINUTE_LIMIT, 10);
  return typeof value === 'number' && value >= 3 && value <= 100 ? value : 10;
}

function setJoinRateLimit(guildId, limit) {
  return setSetting(guildId, KEYS.JOINS_PER_MINUTE_LIMIT, limit);
}

function getPrefix(guildId, defaultPrefix) {
  const override = getSetting(guildId, KEYS.PREFIX_OVERRIDE, null);
  if (typeof override === 'string' && override.length && override.length <= 8 && !/\s/.test(override)) {
    return override;
  }
  return defaultPrefix;
}

function setPrefix(guildId, prefix) {
  return setSetting(guildId, KEYS.PREFIX_OVERRIDE, prefix);
}

// ---------------------------------------------------------------- traps

function isTrapEnabled(guildId, type) {
  const key = type === 'spam' ? KEYS.TRAP_SPAM_ENABLED : type === 'mrbest' ? KEYS.TRAP_MRBEST_ENABLED : KEYS.TRAP_HACKERS_ENABLED;
  return getSetting(guildId, key, false) === true;
}

function setTrapEnabled(guildId, type, enabled) {
  const key = type === 'spam' ? KEYS.TRAP_SPAM_ENABLED : type === 'mrbest' ? KEYS.TRAP_MRBEST_ENABLED : KEYS.TRAP_HACKERS_ENABLED;
  return setSetting(guildId, key, Boolean(enabled));
}

function getTrapSpamChannelId(guildId) {
  const value = getSetting(guildId, KEYS.TRAP_SPAM_CHANNEL, null);
  return typeof value === 'string' && value.length ? value : null;
}

function setTrapSpamChannelId(guildId, channelId) {
  return setSetting(guildId, KEYS.TRAP_SPAM_CHANNEL, channelId || null);
}

function getTrapSpamName(guildId) {
  const value = getSetting(guildId, KEYS.TRAP_SPAM_NAME, null);
  return typeof value === 'string' && value.trim().length ? value.trim() : null;
}

function setTrapSpamName(guildId, name) {
  return setSetting(guildId, KEYS.TRAP_SPAM_NAME, name || null);
}

function getTrapSpamActivatedAt(guildId) {
  const value = getSetting(guildId, KEYS.TRAP_SPAM_ACTIVATED, 0);
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function setTrapSpamActivatedAt(guildId, ms) {
  return setSetting(guildId, KEYS.TRAP_SPAM_ACTIVATED, Number(ms) || 0);
}

function getTrapSpamWarningMessageId(guildId) {
  const value = getSetting(guildId, KEYS.TRAP_SPAM_WARNING_MSG, null);
  return typeof value === 'string' && value.length ? value : null;
}

function setTrapSpamWarningMessageId(guildId, messageId) {
  return setSetting(guildId, KEYS.TRAP_SPAM_WARNING_MSG, messageId || null);
}

function getHackersBanDurationSeconds(guildId) {
  const value = getSetting(guildId, KEYS.TRAP_HACKERS_DURATION, 0);
  if (typeof value === 'number' && Number.isFinite(value) && value >= 60) return value;
  return 24 * 60 * 60;
}

function setHackersBanDurationSeconds(guildId, seconds) {
  return setSetting(guildId, KEYS.TRAP_HACKERS_DURATION, Number(seconds) || 0);
}

function getWelcomeChannelId(guildId) {
  const value = getSetting(guildId, KEYS.WELCOME_CHANNEL, null);
  return typeof value === 'string' && value.length ? value : null;
}

function setWelcomeChannelId(guildId, channelId) {
  return setSetting(guildId, KEYS.WELCOME_CHANNEL, channelId || null);
}

function getWelcomeMessage(guildId) {
  const value = getSetting(guildId, KEYS.WELCOME_MESSAGE, null);
  return typeof value === 'string' && value.trim().length ? value.trim() : null;
}

function setWelcomeMessage(guildId, message) {
  return setSetting(guildId, KEYS.WELCOME_MESSAGE, message || null);
}

// ---------------------------------------------------------------- v2.0

function getLeaveChannelId(guildId) {
  const value = getSetting(guildId, KEYS.LEAVE_CHANNEL, null);
  return typeof value === 'string' && value.length ? value : null;
}

function setLeaveChannelId(guildId, channelId) {
  return setSetting(guildId, KEYS.LEAVE_CHANNEL, channelId || null);
}

function getLeaveMessage(guildId) {
  const value = getSetting(guildId, KEYS.LEAVE_MESSAGE, null);
  return typeof value === 'string' && value.trim().length ? value.trim() : null;
}

function setLeaveMessage(guildId, message) {
  return setSetting(guildId, KEYS.LEAVE_MESSAGE, message || null);
}

function _idList(guildId, key) {
  const value = getSetting(guildId, key, []);
  if (!Array.isArray(value)) return [];
  return value.map(String).filter(id => /^\d{15,25}$/.test(id));
}

function getAutoRoleIds(guildId) {
  return _idList(guildId, KEYS.AUTOROLE_IDS);
}

function setAutoRoleIds(guildId, ids) {
  const clean = Array.from(new Set((ids || []).map(String).filter(id => /^\d{15,25}$/.test(id))));
  return setSetting(guildId, KEYS.AUTOROLE_IDS, clean);
}

function getSelfRoleIds(guildId) {
  return _idList(guildId, KEYS.SELFROLES);
}

function setSelfRoleIds(guildId, ids) {
  const clean = Array.from(new Set((ids || []).map(String).filter(id => /^\d{15,25}$/.test(id))));
  return setSetting(guildId, KEYS.SELFROLES, clean);
}

function getVerifyRoleId(guildId) {
  const value = getSetting(guildId, KEYS.VERIFY_ROLE, null);
  return typeof value === 'string' && /^\d{15,25}$/.test(value) ? value : null;
}

function setVerifyRoleId(guildId, roleId) {
  return setSetting(guildId, KEYS.VERIFY_ROLE, roleId || null);
}

function getVerifyRemoveRoleId(guildId) {
  const value = getSetting(guildId, KEYS.VERIFY_REMOVE_ROLE, null);
  return typeof value === 'string' && /^\d{15,25}$/.test(value) ? value : null;
}

function setVerifyRemoveRoleId(guildId, roleId) {
  return setSetting(guildId, KEYS.VERIFY_REMOVE_ROLE, roleId || null);
}

function getVerifyChannelId(guildId) {
  const value = getSetting(guildId, KEYS.VERIFY_CHANNEL, null);
  return typeof value === 'string' && value.length ? value : null;
}

function setVerifyChannelId(guildId, channelId) {
  return setSetting(guildId, KEYS.VERIFY_CHANNEL, channelId || null);
}

function getVerifyMessageId(guildId) {
  const value = getSetting(guildId, KEYS.VERIFY_MESSAGE, null);
  return typeof value === 'string' && value.length ? value : null;
}

function setVerifyMessageId(guildId, messageId) {
  return setSetting(guildId, KEYS.VERIFY_MESSAGE, messageId || null);
}

// v2.1 monitor guard records are stored as bounded JSON in the per-guild settings table.
function getMonitoredMembers(guildId) {
  const rows = getSetting(guildId, KEYS.MONITORED_MEMBERS, []);
  if (!Array.isArray(rows)) return [];
  return rows
    .filter(row => row && typeof row === 'object' && /^\d{15,25}$/.test(String(row.memberId || '')))
    .slice(0, 100)
    .map(row => ({
      memberId: String(row.memberId),
      username: typeof row.username === 'string' ? row.username.slice(0, 80) : 'Unknown member',
      monitoredAt: Number.isFinite(Number(row.monitoredAt)) ? Number(row.monitoredAt) : 0,
      guardedRoleIds: Array.isArray(row.guardedRoleIds)
        ? [...new Set(row.guardedRoleIds.map(String).filter(id => /^\d{15,25}$/.test(id)))].slice(0, 25)
        : [],
    }));
}

function setMonitoredMembers(guildId, records) {
  const clean = (Array.isArray(records) ? records : [])
    .filter(row => row && /^\d{15,25}$/.test(String(row.memberId || '')))
    .slice(0, 100)
    .map(row => ({
      memberId: String(row.memberId),
      username: String(row.username || 'Unknown member').slice(0, 80),
      monitoredAt: Number.isFinite(Number(row.monitoredAt)) ? Number(row.monitoredAt) : Date.now(),
      guardedRoleIds: [...new Set((Array.isArray(row.guardedRoleIds) ? row.guardedRoleIds : []).map(String).filter(id => /^\d{15,25}$/.test(id)))].slice(0, 25),
    }));
  return setSetting(guildId, KEYS.MONITORED_MEMBERS, clean);
}

function getMonitorAlertChannelId(guildId) {
  const value = getSetting(guildId, KEYS.MONITOR_ALERT_CHANNEL, null);
  return typeof value === 'string' && /^\d{15,25}$/.test(value) ? value : null;
}

function setMonitorAlertChannelId(guildId, channelId) {
  return setSetting(guildId, KEYS.MONITOR_ALERT_CHANNEL, channelId || null);
}

function getStealFormat(guildId) {
  const value = getSetting(guildId, KEYS.STEAL_FORMAT, null);
  if (typeof value === 'string' && value.trim().length && value.trim().length <= 80) return value.trim();
  return null;
}

function setStealFormat(guildId, format) {
  return setSetting(guildId, KEYS.STEAL_FORMAT, format);
}

module.exports = {
  KEYS,
  getSetting,
  setSetting,
  getLogChannelId,
  setLogChannelId,
  isAutomodeEnabled,
  setAutomode,
  isNsfwModerationEnabled,
  setNsfwModeration,
  getNsfwReviewChannelId,
  setNsfwReviewChannelId,
  isAntiraidEnabled,
  setAntiraid,
  getRaidModeUntil,
  setRaidModeUntil,
  isRaidModeActive,
  getJoinRateLimit,
  setJoinRateLimit,
  getPrefix,
  setPrefix,
  getStealFormat,
  setStealFormat,
  getWelcomeChannelId,
  setWelcomeChannelId,
  getWelcomeMessage,
  setWelcomeMessage,
  // v2.0
  getLeaveChannelId,
  setLeaveChannelId,
  getLeaveMessage,
  setLeaveMessage,
  getAutoRoleIds,
  setAutoRoleIds,
  getSelfRoleIds,
  setSelfRoleIds,
  getVerifyRoleId,
  setVerifyRoleId,
  getVerifyRemoveRoleId,
  setVerifyRemoveRoleId,
  getVerifyChannelId,
  setVerifyChannelId,
  getVerifyMessageId,
  setVerifyMessageId,
  getMonitoredMembers,
  setMonitoredMembers,
  getMonitorAlertChannelId,
  setMonitorAlertChannelId,
  isTrapEnabled,
  setTrapEnabled,
  getTrapSpamChannelId,
  setTrapSpamChannelId,
  getTrapSpamName,
  setTrapSpamName,
  getTrapSpamActivatedAt,
  setTrapSpamActivatedAt,
  getTrapSpamWarningMessageId,
  setTrapSpamWarningMessageId,
  getHackersBanDurationSeconds,
  setHackersBanDurationSeconds,
};
