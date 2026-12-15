'use strict';

/**
 * Discord invite link detection and validation.
 *
 * Only links that Discord confirms are real guild invites are ever treated as
 * invites. Ordinary URLs (GitHub, docs, paste sites, etc.) are never blocked.
 */

const { createLogger } = require('./logger');

const log = createLogger('Invites');

// Matches discord.gg/code, discord.com/invite/code, discordapp.com/invite/code,
// dsc.gg/code with optional scheme, www prefix, trailing query string, and
// surrounding punctuation. The negative lookbehind ensures a link embedded in
// another URL path or host (for example example.com/discord.gg/fake) is ignored.
const INVITE_PATTERN =
  /(?<![A-Za-z0-9._/-])(?:https?:\/\/)?(?:www\.)?(?:(discord\.gg)|(?:discord(?:app)?\.com)\/invite|(dsc\.gg))\/([A-Za-z0-9-]{2,32})/gi;

const DISCORD_INVITE_HOSTS = new Set(['discord.gg', 'www.discord.gg', 'discord.com', 'www.discord.com', 'discordapp.com', 'www.discordapp.com']);

/**
 * Find invite candidates in message text.
 * Returns an array of `{ raw, host, code, shortLink }`.
 */
function extractInviteCandidates(text) {
  const input = String(text ?? '');
  const results = [];
  const seen = new Set();
  INVITE_PATTERN.lastIndex = 0;
  let match;
  while ((match = INVITE_PATTERN.exec(input)) !== null) {
    const [raw, discordGg, dscGg, trailing] = [match[0], match[1], match[2], match[3]];
    let code = match[4] || trailing;
    if (!code) continue;
    // Strip trailing punctuation that the pattern may have captured.
    code = code.replace(/[-\s]+$/g, '');
    if (!code || code.length < 2) continue;
    const host = discordGg ? 'discord.gg' : dscGg ? 'dsc.gg' : 'discord';
    const key = `${host}:${code.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    results.push({
      raw,
      host,
      code: code.toLowerCase(),
      shortLink: host === 'dsc.gg',
    });
  }
  return results;
}

/** Whether a URL string is on a Discord invite host. */
function isDiscordInviteUrl(url) {
  try {
    const parsed = new URL(url);
    if (!DISCORD_INVITE_HOSTS.has(parsed.hostname.toLowerCase())) return false;
    return /^\/(?:invite\/)?[A-Za-z0-9-]{2,}/.test(parsed.pathname);
  } catch {
    return false;
  }
}

const lookupCache = new Map(); // key -> { value, expiresAt }
const LOOKUP_TTL_VALID = 10 * 60 * 1000;
const LOOKUP_TTL_INVALID = 2 * 60 * 1000;
const LOOKUP_TTL_ERROR = 30 * 1000;

function cacheGet(key) {
  const entry = lookupCache.get(key);
  if (!entry) return undefined;
  if (entry.expiresAt <= Date.now()) {
    lookupCache.delete(key);
    return undefined;
  }
  return entry.value;
}

function cacheSet(key, value, ttl) {
  lookupCache.set(key, { value, expiresAt: Date.now() + ttl });
  if (lookupCache.size > 1000) {
    const now = Date.now();
    for (const [k, v] of lookupCache) {
      if (v.expiresAt <= now) lookupCache.delete(k);
    }
  }
}

/**
 * Resolve a dsc.gg short link to a Discord invite code by inspecting the
 * redirect location. Returns the extracted code or null when inconclusive.
 */
async function resolveShortLink(code) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    const response = await fetch(`https://dsc.gg/${encodeURIComponent(code)}`, {
      method: 'GET',
      redirect: 'manual',
      signal: controller.signal,
      headers: { 'user-agent': 'DockeDock/1.0 (+invite validation)' },
    });
    const location = response.headers.get('location');
    if (!location) return null;
    let url;
    try {
      url = new URL(location, 'https://dsc.gg');
    } catch {
      return null;
    }
    const host = url.hostname.toLowerCase();
    if (!DISCORD_INVITE_HOSTS.has(host)) return null;
    const match = url.pathname.match(/^\/(?:invite\/)?([A-Za-z0-9-]{2,32})/);
    return match ? match[1].toLowerCase() : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Validate a candidate against Discord.
 *
 * Returns:
 *   { status: 'invite', code, guildName, guildId, channelName } for confirmed guild invites
 *   { status: 'not-invite' } when Discord confirms it is not a guild invite (invalid, or not a server invite)
 *   { status: 'inconclusive' } on API/network failure; callers must NOT delete on this
 */
async function validateCandidate(client, candidate) {
  const cacheKey = `${candidate.host}:${candidate.code}`;
  const cached = cacheGet(cacheKey);
  if (cached) return cached;

  let code = candidate.code;
  if (candidate.shortLink) {
    const resolved = await resolveShortLink(code);
    if (!resolved) {
      const result = { status: 'inconclusive' };
      cacheSet(cacheKey, result, LOOKUP_TTL_ERROR);
      return result;
    }
    code = resolved;
  }

  try {
    const invite = await client.fetchInvite(code);
    const guild = invite.guild || null;
    const isGuildInvite = Boolean(guild && guild.id);
    if (!isGuildInvite) {
      const result = { status: 'not-invite', reason: 'not-verified' };
      cacheSet(cacheKey, result, LOOKUP_TTL_INVALID);
      return result;
    }
    const result = {
      status: 'invite',
      code: invite.code || code,
      guildName: guild.name || 'Unknown Server',
      guildId: guild.id || null,
      channelName: invite.channel?.name || null,
    };
    cacheSet(cacheKey, result, LOOKUP_TTL_VALID);
    return result;
  } catch (error) {
    const codeNumber = typeof error?.code === 'number' ? error.code : Number.parseInt(error?.code, 10);
    const status = error?.status;
    if (codeNumber === 10006 || error?.code === '10006') {
      // Unknown invite code: Discord says this invite does not exist.
      const result = { status: 'not-invite', reason: 'unknown-code' };
      cacheSet(cacheKey, result, LOOKUP_TTL_INVALID);
      return result;
    }
    // Rate limits, 5xx, network failures: inconclusive, never delete.
    log.debug('Invite lookup inconclusive', { status: status ?? null, code: codeNumber || null });
    const result = { status: 'inconclusive' };
    cacheSet(cacheKey, result, LOOKUP_TTL_ERROR);
    return result;
  }
}

/**
 * Validate all candidates in a message.
 *
 * Returns `{ confirmed: [], inconclusive: [] }` where confirmed entries include
 * the original candidate plus the validation result.
 */
async function validateCandidates(client, candidates) {
  const confirmed = [];
  const inconclusive = [];
  for (const candidate of candidates) {
    // eslint-disable-next-line no-await-in-loop
    const result = await validateCandidate(client, candidate);
    if (result.status === 'invite') {
      confirmed.push({ candidate, result });
    } else if (result.status === 'inconclusive') {
      inconclusive.push(candidate);
    }
  }
  return { confirmed, inconclusive };
}

module.exports = {
  INVITE_PATTERN,
  extractInviteCandidates,
  isDiscordInviteUrl,
  validateCandidate,
  validateCandidates,
  resolveShortLink,
};
