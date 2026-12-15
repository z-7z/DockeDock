'use strict';

/**
 * Docke branding: makes the custom Docke emoji available automatically.
 *
 * Resolution order:
 *  1. Any guild emoji with the Docke ID (legacy: emoji already uploaded by hand).
 *  2. Application emoji named "Docke" (the bot's own emoji collection).
 *  3. Application emoji with the configured Docke ID.
 *  4. Upload assets/docke-emoji.png as an application emoji (bot-owned, works in
 *     every server the bot joins).
 *  5. If application emojis are unavailable, upload the emoji into every guild
 *     where the bot has Manage Expressions (and try again when it joins a new
 *     guild via ensureGuildDockeEmoji).
 *
 * The emoji is used only at the start of card titles (see utils/ui.js). When no
 * source is available the title falls back to plain text without the emoji.
 */

const fs = require('node:fs');
const path = require('node:path');
const { PermissionFlagsBits } = require('discord.js');
const { setDockeEmojiAvailable, setDockeEmoji, resetDockeEmojiAvailability } = require('../utils/ui');
const { createLogger } = require('../utils/logger');

const log = createLogger('Branding');

const DOCKE_EMOJI_NAME = 'Docke';
const ASSET_PATH = path.join(__dirname, '..', '..', 'assets', 'docke-emoji.png');
const appEmojiCache = new Map(); // clientId -> ApplicationEmoji
let guildUploadAttempted = new Set(); // guildIds already tried during this process

function readAsset() {
  try {
    return fs.readFileSync(ASSET_PATH);
  } catch (error) {
    log.warn('Docke emoji asset could not be read', { path: ASSET_PATH, error: error?.message || String(error) });
    return null;
  }
}

function findByIdOrName(collection, id) {
  if (!collection) return null;
  if (id && typeof collection.get === 'function') {
    const byId = collection.get(id);
    if (byId) return byId;
  }
  if (typeof collection.find === 'function') {
    const byName = collection.find(emoji => String(emoji.name || '').toLowerCase() === DOCKE_EMOJI_NAME.toLowerCase());
    if (byName) return byName;
  }
  // Plain Map (or any iterable of emojis): fall back to scanning values.
  if (typeof collection.values === 'function') {
    for (const emoji of collection.values()) {
      if (emoji && String(emoji.name || '').toLowerCase() === DOCKE_EMOJI_NAME.toLowerCase()) return emoji;
    }
  }
  return null;
}

/**
 * Ensure the bot's application emoji exists; returns the emoji or null.
 * Uploads from assets/docke-emoji.png when missing.
 */
async function ensureApplicationEmoji(client) {
  if (!client?.application?.emojis) return null;
  const cacheKey = client.application.id || 'application';
  try {
    const emojis = await client.application.emojis.fetch();
    const existing = findByIdOrName(emojis, null);
    if (existing) {
      appEmojiCache.set(cacheKey, existing);
      return existing;
    }
    const asset = readAsset();
    if (!asset) return null;
    const created = await client.application.emojis.create({ attachment: asset, name: DOCKE_EMOJI_NAME });
    appEmojiCache.set(cacheKey, created);
    log.info('Uploaded the Docke emoji as an application emoji', { emojiId: created.id, name: created.name });
    return created;
  } catch (error) {
    log.debug('Application emoji setup failed', { error: error?.message || String(error) });
    return null;
  }
}

/**
 * Try to upload the Docke emoji into a single guild where the bot can manage
 * expressions. Used as a fallback when application emojis are unavailable.
 */
async function ensureGuildEmoji(guild) {
  if (!guild) return null;
  try {
    if (guildUploadAttempted.has(guild.id)) {
      const existingNow = findByIdOrName(guild.emojis?.cache, null);
      return existingNow || null;
    }
    const existing = findByIdOrName(guild.emojis?.cache, null);
    if (existing) {
      guildUploadAttempted.add(guild.id);
      return existing;
    }
    const me = guild.members?.me;
    if (!me || !me.permissions?.has(PermissionFlagsBits.ManageGuildExpressions)) return null;
    if (!guild.emojis || typeof guild.emojis.create !== 'function') return null;
    const asset = readAsset();
    if (!asset) return null;
    guildUploadAttempted.add(guild.id);
    // Slot check: emoji pools are per boost tier (50/100/150/250 each type).
    const staticCount = [...guild.emojis.cache.values()].filter(emoji => !emoji.animated).length;
    const limits = { 0: 50, 1: 100, 2: 150, 3: 250 };
    const limit = limits[guild.premiumTier] ?? 50;
    if (staticCount >= limit) {
      log.debug('No emoji slots available for the Docke emoji', { guildId: guild.id, staticCount, limit });
      return null;
    }
    const created = await guild.emojis.create({
      attachment: asset,
      name: DOCKE_EMOJI_NAME,
      reason: 'DockeDock branding emoji (uploaded automatically)',
    });
    log.info('Uploaded the Docke emoji to a server', { guildId: guild.id, emojiId: created.id });
    return created;
  } catch (error) {
    log.debug('Guild emoji setup failed', { guildId: guild.id, error: error?.message || String(error) });
    return null;
  }
}

/**
 * Ensure a freshly joined guild also has the Docke emoji when application
 * emojis are not available. Safe to call on every guildMemberAdd/ready.
 */
async function ensureGuildDockeEmoji(guild) {
  if (!guild) return null;
  if (appEmojiCache.size > 0) return null; // application emoji already handles every guild
  const existing = findByIdOrName(guild.emojis?.cache, null);
  if (existing) return existing;
  const created = await ensureGuildEmoji(guild);
  if (created) {
    setDockeEmoji(created.id);
    setDockeEmojiAvailable(true);
  }
  return created || null;
}

/**
 * Called from the ready event. Returns true when the Docke emoji is available.
 */
async function refreshDockeEmojiAvailability(client) {
  if (!client) return true;

  const use = emoji => {
    if (!emoji) return false;
    setDockeEmoji(emoji.id || emoji);
    setDockeEmojiAvailable(true);
    return true;
  };

  // 1. Application emoji (bot-owned, works everywhere). Uploads it if missing.
  const appEmoji = await ensureApplicationEmoji(client);
  if (use(appEmoji)) return true;

  // 2. Any guild emoji named Docke (already present on disk cache).
  const guildEmoji = client.emojis?.cache ? findByIdOrName(client.emojis.cache, null) : null;
  if (use(guildEmoji)) return true;

  // 3. Legacy custom Docke emoji id in a guild.
  const { DOCKE_EMOJI_ID } = require('../utils/ui');
  if (DOCKE_EMOJI_ID && client.emojis?.cache?.has(DOCKE_EMOJI_ID)) {
    setDockeEmoji(DOCKE_EMOJI_ID);
    setDockeEmojiAvailable(true);
    return true;
  }

  // 4. Guild upload fallback across every server the bot is in.
  for (const guild of client.guilds?.cache?.values?.() || []) {
    // eslint-disable-next-line no-await-in-loop
    const created = await ensureGuildEmoji(guild);
    if (use(created)) return true;
  }

  // Positively nowhere: omit the emoji from titles rather than showing a broken glyph.
  resetDockeEmojiAvailability();
  setDockeEmojiAvailable(false);
  log.warn('Docke emoji is not available and could not be uploaded; titles will omit it');
  return false;
}

function resetForTests() {
  appEmojiCache.clear();
  guildUploadAttempted = new Set();
}

module.exports = {
  refreshDockeEmojiAvailability,
  ensureApplicationEmoji,
  ensureGuildDockeEmoji,
  DOCKE_EMOJI_NAME,
  ASSET_PATH,
  _test: { resetForTests, findByIdOrName, appEmojiCache },
};
