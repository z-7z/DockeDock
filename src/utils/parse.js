'use strict';

/**
 * Command argument parsing utilities.
 */

/**
 * Split a raw command argument string into tokens, respecting double and single
 * quotes. Example: `@user "spamming links" extra` -> ['@user', 'spamming links', 'extra']
 */
function tokenize(input) {
  const text = String(input ?? '');
  const tokens = [];
  let current = '';
  let quote = null;
  let hasToken = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quote) {
      if (char === quote) {
        quote = null;
      } else if (char === '\\' && i + 1 < text.length && (text[i + 1] === quote || text[i + 1] === '\\')) {
        i += 1;
        current += text[i];
      } else {
        current += char;
      }
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      hasToken = true;
      continue;
    }
    if (/\s/.test(char)) {
      if (current.length || hasToken) {
        tokens.push(current);
        current = '';
        hasToken = false;
      }
      continue;
    }
    current += char;
  }
  if (current.length || hasToken) tokens.push(current);
  return tokens;
}

/**
 * Parse a user target from the first token(s). Supports mentions, raw IDs and
 * `<@!id>` forms. Returns { id, rest } where rest is the remaining reason text
 * re-joined from the original string (so quotes inside a reason survive).
 */
function extractUserTarget(rawArgs, guild) {
  const text = String(rawArgs ?? '').trim();
  if (!text) return { id: null, reason: '' };

  const patterns = [/^<@!?(\d{15,25})>/, /^(\d{15,25})/];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match) {
      const id = match[1];
      let rest = text.slice(match[0].length).trim();
      // If the token after the mention is unquoted spaces, keep the whole rest.
      rest = unquoteWhole(rest);
      return { id, reason: rest };
    }
  }
  return { id: null, reason: text };
}

function unquoteWhole(text) {
  const trimmed = String(text ?? '').trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      const inner = trimmed.slice(1, -1);
      // Only unwrap if the quotes are a single wrapping pair.
      if (!inner.includes(first)) return inner;
    }
  }
  return trimmed;
}

/**
 * Parse a role target (mention or ID) from raw args. Returns { id, rest }.
 */
function extractRoleTarget(rawArgs) {
  const text = String(rawArgs ?? '').trim();
  if (!text) return { id: null, rest: '' };
  const patterns = [/^<@&(\d{15,25})>/, /^(\d{15,25})/];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match) return { id: match[1], rest: text.slice(match[0].length).trim() };
  }
  return { id: null, rest: text };
}

/**
 * Parse a channel target (mention or ID) from raw args. Returns { id, rest }.
 */
function extractChannelTarget(rawArgs) {
  const text = String(rawArgs ?? '').trim();
  if (!text) return { id: null, rest: '' };
  const patterns = [/^<#(\d{15,25})>/, /^(\d{15,25})/];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match) return { id: match[1], rest: text.slice(match[0].length).trim() };
  }
  return { id: null, rest: text };
}

const EMOJI_MENTION_REGEX = /^<(a?):([A-Za-z0-9_~]{2,32}):(\d{15,25})>$/;

/**
 * Parse a custom emoji mention such as `<:name:123>` or `<a:name:123>`.
 * Also accepts a bare `name:123` or `a:name:123` form.
 */
function parseEmojiMention(raw) {
  const text = String(raw ?? '').trim();
  let match = text.match(EMOJI_MENTION_REGEX);
  if (match) {
    return { animated: match[1] === 'a', name: match[2], id: match[3] };
  }
  match = text.match(/^(a?):([A-Za-z0-9_~]{2,32}):(\d{15,25})$/);
  if (match) {
    return { animated: match[1] === 'a', name: match[2], id: match[3] };
  }
  return null;
}

const DURATION_UNITS = {
  s: 1,
  sec: 1,
  secs: 1,
  second: 1,
  seconds: 1,
  m: 60,
  min: 60,
  mins: 60,
  minute: 60,
  minutes: 60,
  h: 3600,
  hr: 3600,
  hrs: 3600,
  hour: 3600,
  hours: 3600,
  d: 86400,
  day: 86400,
  days: 86400,
};

/**
 * Parse a human duration like `10m`, `1h30m`, `2 days`, `90s`.
 * Returns seconds (integer) or null when invalid.
 */
function parseDuration(input) {
  const text = String(input ?? '').trim().toLowerCase();
  if (!text) return null;
  const compact = text.replace(/\s+/g, '');
  const regex = /(\d+(?:\.\d+)?)([a-z]+)/g;
  let total = 0;
  let matched = false;
  let consumed = '';
  let match;
  while ((match = regex.exec(compact)) !== null) {
    consumed += match[0];
    const unit = DURATION_UNITS[match[2]];
    if (!unit) return null;
    total += Number.parseFloat(match[1]) * unit;
    matched = true;
  }
  if (!matched || consumed !== compact) return null;
  if (!Number.isFinite(total) || total <= 0) return null;
  return Math.round(total);
}

/**
 * Validate a Discord timeout duration.
 * Discord allows timeouts up to 28 days. Minimum sensible value is 1 minute.
 */
const MAX_TIMEOUT_SECONDS = 28 * 24 * 60 * 60;

function parseTimeoutDuration(input) {
  const seconds = parseDuration(input);
  if (seconds === null) {
    return { valid: false, seconds: null, error: 'Invalid duration. Use forms like `10m`, `1h`, `2d` or `1h30m`.' };
  }
  if (seconds < 60) {
    return { valid: false, seconds, error: 'Duration is too short. The minimum timeout is 1 minute.' };
  }
  if (seconds > MAX_TIMEOUT_SECONDS) {
    return { valid: false, seconds, error: 'Duration is too long. Discord allows timeouts up to 28 days.' };
  }
  return { valid: true, seconds, error: null };
}

/**
 * Format seconds into a compact human string like `1h 30m`.
 */
function formatDuration(totalSeconds) {
  let seconds = Math.max(0, Math.round(Number(totalSeconds) || 0));
  if (seconds < 60) return `${seconds}s`;
  const days = Math.floor(seconds / 86400);
  seconds -= days * 86400;
  const hours = Math.floor(seconds / 3600);
  seconds -= hours * 3600;
  const minutes = Math.floor(seconds / 60);
  seconds -= minutes * 60;
  const parts = [];
  if (days) parts.push(`${days}d`);
  if (hours) parts.push(`${hours}h`);
  if (minutes) parts.push(`${minutes}m`);
  if (seconds && parts.length < 2) parts.push(`${seconds}s`);
  return parts.join(' ') || '0s';
}

/**
 * Parse a positive integer from user input (also accepts `10k` style suffixes).
 */
function parseCount(input, { min = 1, max = 100 } = {}) {
  const text = String(input ?? '').trim().toLowerCase();
  if (!text) return null;
  const match = text.match(/^(\d+)(k?)$/);
  if (!match) return null;
  let value = Number.parseInt(match[1], 10);
  if (match[2] === 'k') value *= 1000;
  if (!Number.isFinite(value) || value < min || value > max) return null;
  return value;
}

/** Split a comma-separated list of invite codes/URLs. */
function splitList(input) {
  return String(input ?? '')
    .split(/[,\s]+/)
    .map(part => part.trim())
    .filter(Boolean);
}

/**
 * Parse "on" / "off" style switches. Returns true, false or null.
 */
function parseToggle(input) {
  const value = String(input ?? '').trim().toLowerCase();
  if (['on', 'enable', 'enabled', 'true', 'yes', '1'].includes(value)) return true;
  if (['off', 'disable', 'disabled', 'false', 'no', '0'].includes(value)) return false;
  return null;
}

module.exports = {
  tokenize,
  extractUserTarget,
  extractRoleTarget,
  extractChannelTarget,
  parseEmojiMention,
  parseDuration,
  parseTimeoutDuration,
  formatDuration,
  parseCount,
  splitList,
  parseToggle,
  unquoteWhole,
  MAX_TIMEOUT_SECONDS,
};
