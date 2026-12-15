'use strict';

/**
 * Docke 3D Fluency icons (v1.4, extended in v1.6).
 *
 * The bot ships a small set of 3D Fluency style icons (assets/icons/*.png).
 * At startup they are uploaded as Discord application emojis (with a guild
 * upload fallback) so they work in every server the bot joins.
 *
 * `icon('shield')` returns the ready `<:DockeShield:id>` mention, or an empty
 * string when the icon is not available — cards stay readable either way.
 */

const path = require('node:path');

const ICON_DIR = path.join(__dirname, '..', '..', 'assets', 'icons');

const ICONS = {
  shield: { key: 'shield', name: 'DockeShield', file: 'shield.png', description: 'Protection • banned members' },
  deny: { key: 'deny', name: 'DockeDeny', file: 'deny.png', description: 'Blocked • bans that failed' },
  trash: { key: 'trash', name: 'DockeTrash', file: 'trash.png', description: 'Deleted messages' },
  stats: { key: 'stats', name: 'DockeStats', file: 'stats.png', description: 'Statistics and reports' },
  safe: { key: 'safe', name: 'DockeSafe', file: 'safe.png', description: 'Safe • clean' },
  // v1.6: five more icons in the same 3D Fluency style.
  megaphone: { key: 'megaphone', name: 'DockeMegaphone', file: 'megaphone.png', description: 'Announcements • owner messages' },
  crown: { key: 'crown', name: 'DockeCrown', file: 'crown.png', description: 'Server owner' },
  gear: { key: 'gear', name: 'DockeGear', file: 'gear.png', description: 'Settings • configuration' },
  info: { key: 'info', name: 'DockeInfo', file: 'info.png', description: 'Information • help' },
  fun: { key: 'fun', name: 'DockeFun', file: 'fun.png', description: 'Fun commands' },
  clock: { key: 'clock', name: 'DockeClock', file: 'clock.png', description: 'Time • latency • timeouts' },
  user: { key: 'user', name: 'DockeUser', file: 'user.png', description: 'Members • users' },
  // v1.7: three more icons (warnings, locks and mutes).
  warning: { key: 'warning', name: 'DockeWarning', file: 'warning.png', description: 'Warnings • cautions' },
  lock: { key: 'lock', name: 'DockeLock', file: 'lock.png', description: 'Channel locks • protected resources' },
  mute: { key: 'mute', name: 'DockeMute', file: 'mute.png', description: 'Timeouts • muted members' },
};

const mentions = new Map(); // key -> '<:DockeShield:123456789>' (application emojis: work everywhere)
const guildMentions = new Map(); // guildId -> Map(key -> mention) (guild upload fallback)

function iconKeys() {
  return Object.keys(ICONS);
}

function iconDefinition(key) {
  return ICONS[key] || null;
}

function iconName(key) {
  const def = ICONS[key];
  return def ? def.name : null;
}

function toMention(def, emojiOrId) {
  if (!emojiOrId) return null;
  const value = String(emojiOrId);
  if (/^<a?:[A-Za-z0-9_]+:\d+>$/.test(value)) return value;
  if (/^\d+$/.test(value)) return `<:${def.name}:${value}>`;
  return null;
}

/**
 * Register an uploaded icon by id or full mention.
 * Pass `guildId` for guild-uploaded emojis (they only work inside that guild);
 * omit it for application emojis (they work in every guild).
 */
function setIcon(key, emojiOrId, guildId = null) {
  const def = ICONS[key];
  const mention = toMention(def, emojiOrId);
  if (!mention) return false;
  if (guildId) {
    let map = guildMentions.get(String(guildId));
    if (!map) {
      map = new Map();
      guildMentions.set(String(guildId), map);
    }
    map.set(key, mention);
    return true;
  }
  mentions.set(key, mention);
  return true;
}

function getIcon(key, guildId = null) {
  return icon(key, guildId);
}

/**
 * `<:DockeShield:id>` when the icon is available, otherwise an empty string.
 * Application emojis win; a guild-uploaded icon is used when `guildId` is
 * given (the message must be sent in that guild).
 */
function icon(key, guildId = null) {
  const global = mentions.get(key);
  if (global) return global;
  if (guildId) return guildMentions.get(String(guildId))?.get(key) || '';
  return '';
}

function hasIcon(key, guildId = null) {
  return Boolean(icon(key, guildId));
}

function resetIcons() {
  mentions.clear();
  guildMentions.clear();
}

/** All known icons (for upload loops and diagnostics). */
function listIcons() {
  return Object.values(ICONS).map(def => ({ ...def }));
}

module.exports = {
  ICON_DIR,
  ICONS,
  iconKeys,
  iconDefinition,
  iconName,
  setIcon,
  getIcon,
  icon,
  hasIcon,
  resetIcons,
  listIcons,
};
