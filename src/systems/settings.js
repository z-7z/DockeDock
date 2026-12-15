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
};
