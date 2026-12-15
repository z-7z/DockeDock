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
