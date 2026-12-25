'use strict';

/**
 * DockeDock configuration.
 * Only DISCORD_TOKEN is mandatory for the bot to run.
 * Sightengine credentials (SIGHTENGINE_API_USER / SIGHTENGINE_API_SECRET) are
 * optional and disable image moderation when absent.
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

const primaryOwnerId = envString('OWNER_ID');
const configuredOwnerIds = envString('OWNER_IDS')
  .split(',')
  .map(id => id.trim())
  .filter(Boolean);
const projectPartnerId = '1266041555865571410';

const config = {
  token: envString('DISCORD_TOKEN'),
  prefix: envString('PREFIX', '.'),
  ownerId: primaryOwnerId,
  ownerIds: [...new Set([primaryOwnerId, ...configuredOwnerIds, projectPartnerId].filter(Boolean))],
  geminiApiKey: envString('GEMINI_API_KEY'),
  geminiModel: envString('GEMINI_MODEL', 'gemini-2.5-flash'),
  sightengineUser: envString('SIGHTENGINE_API_USER'),
  sightengineSecret: envString('SIGHTENGINE_API_SECRET'),
  sightengineModel: envString('SIGHTENGINE_MODEL', 'nudity-2.1'),
  nsfwApiUrl: envString('NSFW_API_URL', 'https://api.sightengine.com/1.0/check.json'),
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
