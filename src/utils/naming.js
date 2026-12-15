'use strict';

/**
 * Emoji naming helpers for `.steal`.
 *
 * Discord only accepts letters, digits and underscores in emoji names
 * (2-32 characters), so every separator in a custom format is normalised to
 * `_` (for example `arena-hiii` is stored as `arena_hiii`).
 *
 * Format tokens:
 *   {server} or {N}  -> the server the emoji was stolen from
 *   {name}   or {E}  -> the original emoji name
 *   {id}             -> the emoji id
 */

const DEFAULT_STEAL_FORMAT = '{server}_{name}';
const MAX_EMOJI_NAME = 32;
const MAX_SERVER_TOKEN = 14;
const MAX_FORMAT_LENGTH = 80;

/** Keep only Discord-safe characters (letters, digits, underscores). */
function toDiscordSafe(value, maxLength = MAX_EMOJI_NAME) {
  const cleaned = String(value ?? '')
    .replace(/[^A-Za-z0-9_]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned.slice(0, Math.max(0, maxLength));
}

/** Make an emoji name Discord will accept (2-32 chars, safe characters). */
function sanitizeEmojiName(name) {
  const cleaned = toDiscordSafe(name, MAX_EMOJI_NAME);
  if (cleaned.length >= 2) return cleaned;
  const padded = `${cleaned}_`.slice(0, MAX_EMOJI_NAME);
  return padded.length >= 2 ? padded : 'emoji';
}

/** True when the format contains a token that inserts the emoji name. */
function formatHasNameToken(format) {
  return /\{(?:name|emoji|e)\}/i.test(String(format || ''));
}

/**
 * Validate a user supplied naming format.
 * Returns `{ ok: true, format }` or `{ ok: false, error }`.
 */
function normalizeStealFormat(input) {
  const raw = String(input ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .trim();
  if (!raw) {
    return { ok: false, error: 'Give a naming format like `{server}_{name}`.' };
  }
  if (raw.length > MAX_FORMAT_LENGTH) {
    return { ok: false, error: `That naming format is too long (maximum ${MAX_FORMAT_LENGTH} characters).` };
  }
  const hasName = formatHasNameToken(raw);
  const hasServer = /\{(?:server|n)\}/i.test(raw);
  if (hasName) return { ok: true, format: raw };
  if (hasServer) {
    // A server token without {name} would lose the original emoji name.
    return {
      ok: false,
      error: 'The format must include `{name}` so the emoji keeps its name. Example: `{server}_{name}`.',
    };
  }
  // A plain prefix like `steal_` keeps the emoji name appended.
  return { ok: true, format: `${raw}_{name}` };
}

/**
 * Build the Discord-safe name for a stolen emoji.
 *
 * @param {object} options
 * @param {string} [options.format] - naming format, default `{server}_{name}`
 * @param {string} [options.serverName] - name of the server the emoji came from
 * @param {string} [options.emojiName] - original emoji name
 * @param {string} [options.emojiId] - emoji id
 */
function buildEmojiName({ format = DEFAULT_STEAL_FORMAT, serverName = '', emojiName = '', emojiId = '' } = {}) {
  const template = String(format || DEFAULT_STEAL_FORMAT);
  const server = toDiscordSafe(serverName, MAX_SERVER_TOKEN) || 'emoji';
  const name = toDiscordSafe(emojiName, MAX_EMOJI_NAME) || 'emoji';
  const id = String(emojiId || '').replace(/\D+/g, '');

  const resolved = template
    .replace(/\{(?:server|n)\}/gi, server)
    .replace(/\{(?:name|emoji|e)\}/gi, name)
    .replace(/\{id\}/gi, id);

  return sanitizeEmojiName(resolved);
}

/**
 * Return an unused variant of `base` (`base`, `base_2`, `base_3`, ...) or null
 * when every candidate is already taken.
 *
 * @param {string} base
 * @param {Set<string>|Array<string>} taken - existing names (any case)
 */
function uniqueEmojiName(base, taken) {
  const used = new Set([...(taken || [])].map(name => String(name).toLowerCase()));
  const clean = sanitizeEmojiName(base);
  if (!used.has(clean.toLowerCase())) return clean;
  for (let index = 2; index <= 9; index += 1) {
    const suffix = `_${index}`;
    const candidate = sanitizeEmojiName(`${clean.slice(0, MAX_EMOJI_NAME - suffix.length)}${suffix}`);
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
  return null;
}

module.exports = {
  DEFAULT_STEAL_FORMAT,
  MAX_EMOJI_NAME,
  MAX_SERVER_TOKEN,
  toDiscordSafe,
  sanitizeEmojiName,
  formatHasNameToken,
  normalizeStealFormat,
  buildEmojiName,
  uniqueEmojiName,
};
