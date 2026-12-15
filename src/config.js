'use strict';

/**
 * DockeDock configuration.
 * Only DISCORD_TOKEN is mandatory for the bot to run.
 * NSFW_API_KEY is optional and disables image moderation when absent.
 */

function envString(name, fallback = '') {
  const value = process.env[name];
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  return trimmed.length ? trimmed : fallback;
}

function envFloat(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === null || raw === '') return fallback;
  const value = Number.parseFloat(raw);
  if (!Number.isFinite(value)) return fallback;
  return value;
}

function envInt(name, fallback, min, max) {
  const raw = process.env[name];
  if (raw === undefined || raw === null || raw === '') return fallback;
  const value = Number.parseInt(raw, 10);
  if (!Number.isFinite(value)) return fallback;
  if (typeof min === 'number' && value < min) return fallback;
  if (typeof max === 'number' && value > max) return fallback;
  return value;
}

const config = {
  token: envString('DISCORD_TOKEN'),
  prefix: envString('PREFIX', '.'),
  ownerId: envString('OWNER_ID'),
  nsfwApiKey: envString('NSFW_API_KEY'),
  nsfwApiUrl: envString('NSFW_API_URL', 'https://api.deepai.org/api/nsfw-detector'),
  nsfwHighThreshold: envFloat('NSFW_HIGH_THRESHOLD', 0.85),
  nsfwReviewThreshold: envFloat('NSFW_REVIEW_THRESHOLD', 0.5),
  databasePath: envString('DATABASE_PATH'),
  raidModeMinutes: envInt('RAID_MODE_MINUTES', 10, 1, 240),
  logLevel: envString('LOG_LEVEL', 'info').toLowerCase(),
  nodeEnv: envString('NODE_ENV', 'production'),
};

// Keep thresholds ordered and inside 0..1.
if (!(config.nsfwHighThreshold > 0 && config.nsfwHighThreshold <= 1)) {
  config.nsfwHighThreshold = 0.85;
}
if (!(config.nsfwReviewThreshold > 0 && config.nsfwReviewThreshold < config.nsfwHighThreshold)) {
  config.nsfwReviewThreshold = Math.min(0.5, config.nsfwHighThreshold - 0.05);
  if (!(config.nsfwReviewThreshold > 0)) config.nsfwReviewThreshold = 0.1;
}

// A custom prefix must be a short single token without whitespace.
if (!config.prefix || /\s/.test(config.prefix) || config.prefix.length > 8) {
  config.prefix = '.';
}

module.exports = config;
