'use strict';

/**
 * DockeDock traps (decoy rejoin rooms).
 *
 * Three protection traps:
 *
 *   spam   - "A spams trap": creates ONE open decoy room and posts a simple
 *            stats card (members banned, messages deleted, ban log). Anyone who
 *            writes there gets a TEMPORARY ban and their fresh message is
 *            deleted immediately. Old messages (older than the trap activation)
 *            are never touched. If the bot cannot ban (missing permission or
 *            role too low), it deletes the offender's messages and posts a
 *            "Docke Failed" notice instead. The owner can choose the room name;
 *            only one trap room is ever created.
 *
 *   mrbest - "A mrbest trap": catches accounts that blast fake receipts or
 *            fake "free money" screenshots (4+ images in a burst, or 4+ images
 *            scattered across rooms in a short time). The author's messages are
 *            removed and the account gets a TEMPORARY ban (or "Docke Failed").
 *
 *   hackers- "A hackers trap": catches compromised accounts posting other
 *            servers' invites / NSFW links. Confirmed links are deleted and the
 *            author gets a TEMPORARY ban (never permanent) that is lifted
 *            automatically when it expires.
 */

const {
  PermissionFlagsBits,
  ChannelType,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require('discord.js');
const { createLogger } = require('../utils/logger');
const { UserError, friendlyDiscordError } = require('../utils/errors');
const {
  card,
  escapeText,
  kvLines,
  bulletList,
  actionRow,
  button,
  select,
  payloadFromCard,
  ButtonStyle,
} = require('../utils/ui');
const {
  ackComponent,
  acknowledgeThenUpdate,
  finishReply,
  sendEphemeral,
  updateCard,
} = require('../utils/interact');
const {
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
} = require('./settings');
const {
  logEvent,
  kvBlock,
  userLine,
  markOwnAction,
} = require('./modlog');
const {
  addTempBan,
  getTempBan,
  removeTempBan,
  listTempBans,
  listAllTempBans,
  isTrustedInvite,
  getTrapStats,
  bumpTrapStats,
  addTrapLog,
  listTrapLog,
} = require('../utils/db');
const { icon } = require('../utils/icons');
const { extractInviteCandidates, validateCandidates } = require('../utils/invites');
const { hasPermission, botAbove } = require('../utils/discord');
const { registerNamespace } = require('./interactions');
const { formatDuration, parseDuration } = require('../utils/parse');

const log = createLogger('Traps');

// ------------------------------------------------------------------ constants

const TRAP_TYPES = ['spam', 'mrbest', 'hackers'];

// Image burst: 4+ images in a short burst is treated as image spam.
const IMAGE_BURST_THRESHOLD = 4;
const IMAGE_BURST_WINDOW_MS = 12 * 1000;
// ...or 4+ images spread across rooms within this longer window.
const IMAGE_SPREAD_WINDOW_MS = 3 * 60 * 1000;
// Any message in the spam trap room triggers the spam defence.
const SPAM_TRAP_RETURN_WINDOW_MS = 30 * 60 * 1000;
const SPAM_KICK_DEDUPE_MS = 15 * 1000;
const SPAM_KICK_REASON = 'DockeDock spam trap: writing in the trap room is not allowed';
const MRBEST_KICK_COOLDOWN_MS = 10 * 60 * 1000;
const HACKERS_DEFAULT_BAN_SECONDS = 24 * 60 * 60;
const HACKERS_MAX_BAN_SECONDS = 7 * 24 * 60 * 60;
const HACKERS_BAN_REASON = 'DockeDock hackers trap: compromised account posting invites or NSFW links';
const MRBEST_KICK_REASON = 'DockeDock mrbest trap: image spam (fake receipts / fake money proofs)';
const SPAM_FOLLOWUP_KICK_REASON = 'DockeDock spam trap: flagged account posted a new message';

// v1.4: labels used by the trap room stats + ban log card.
const TRAP_ACTION_LABELS = {
  ban: 'Banned',
  kick: 'Kicked',
  delete: 'Messages deleted',
  failed: 'Failed',
};

// Adult / NSFW site domains. Matching is anchored on the domain (a leading
// boundary plus a dot TLD) so ordinary words like "xxx" or "hentai" in normal
// chat never trigger a false positive.
const NSFW_URL_PATTERN = new RegExp(
  [
    '(?:^|[^a-z0-9-])',
    '(?:https?:\\/\\/)?',
    '(?:www\\.)?',
    '(?:',
    [
      'pornhub\\.com', 'xvideos\\.com', 'xhamster\\.com', 'xnxx\\.com', 'redtube\\.com',
      'youporn\\.com', 'onlyfans\\.com', 'fapello\\.com', 'rule34\\.xxx', 'rule34\\.paheal\\.net',
      'e621\\.net', 'nhentai\\.net', 'hanime\\.tv', 'hentaihaven\\.xxx', 'chaturbate\\.com',
      'stripchat\\.com', 'livejasmin\\.com', 'bongacams\\.com', 'spankbang\\.com', 'erome\\.com',
      'motherless\\.com', 'beeg\\.com', 'tnaflix\\.com', 'hqporner\\.com', 'javhd\\.com',
      'jable\\.tv', 'missav\\.com', 'eporner\\.com', 'sexvid\\.xxx', 'cam4\\.com',
      'camwhores\\.tv', 'fapdu\\.com', 'faphouse\\.com', 'porn\\.com', 'pornhat\\.com',
      'sexchat\\.hu', 'pixiv\\.net\\/artworks\\/[^\\s]*r-18',
    ].join('|'),
    ')',
  ].join(''),
  'i',
);

// Flagged spammers: `${guildId}:${userId}` -> { expiresAt, reason, banned, lastKickAt }
const flaggedSpammers = new Map();
// Image burst tracking: `${guildId}:${userId}` -> [timestamps...]
const imageBursts = new Map();
// Per-guild recent image spam action dedupe
const lastMrbestAction = new Map(); // `${guildId}:${userId}` -> timestamp
// Tracking for trap bans to avoid duplicate actions/audits
const trapKickMarks = new Map(); // `${guildId}:${userId}` -> timestamp

function key(guildId, userId) {
  return `${guildId}:${userId}`;
}

/** Icon mention for a guild (application emoji first, guild upload fallback). */
function guildIcon(guildId, name) {
  return icon(name, guildId);
}

// Tiny per-guild cache so the hot per-message path does not hit SQLite four
// times for every message. Invalidated whenever a trap setting changes.
const configCache = new Map(); // guildId -> { at, spamEnabled, spamChannelId, mrbestEnabled, hackersEnabled }
const CONFIG_TTL_MS = 5000;

function invalidateTrapConfig(guildId) {
  if (guildId) configCache.delete(guildId);
  else configCache.clear();
}

function trapConfig(guildId) {
  const now = Date.now();
  const cached = configCache.get(guildId);
  if (cached && now - cached.at < CONFIG_TTL_MS) return cached;
  const fresh = {
    at: now,
    spamEnabled: isTrapEnabled(guildId, 'spam'),
    spamChannelId: getTrapSpamChannelId(guildId),
    mrbestEnabled: isTrapEnabled(guildId, 'mrbest'),
    hackersEnabled: isTrapEnabled(guildId, 'hackers'),
  };
  configCache.set(guildId, fresh);
  if (configCache.size > 2000) {
    for (const [id, entry] of configCache) {
      if (now - entry.at > CONFIG_TTL_MS) configCache.delete(id);
    }
  }
  return fresh;
}

function safeInt(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

// ----------------------------------------------------------- trap "enabled" API

function isEnabled(guildId, type) {
  return isTrapEnabled(guildId, type);
}

function setEnabled(guildId, type, enabled) {
  const result = setTrapEnabled(guildId, type, enabled);
  invalidateTrapConfig(guildId);
  return result;
}

// --------------------------------------------------------------- spam trap

/**
 * Create the single decoy spam trap room.
 * Only ONE trap room is ever created per server (the existing one is reused).
 */
async function createSpamTrap(guild, options = {}) {
  const me = guild.members.me;
  if (!me) throw new UserError('I am no longer a member of this server.');
  if (!hasPermission(me, PermissionFlagsBits.ManageChannels)) {
    throw new UserError('I am missing the **Manage Channels** permission.');
  }

  // Reuse the existing trap room when it is still present: never create a second one.
  const existingId = getTrapSpamChannelId(guild.id);
  let channel = existingId ? guild.channels.cache.get(existingId) : null;
  if (!channel && existingId) {
    try {
      channel = await guild.channels.fetch(existingId);
    } catch {
      channel = null;
    }
  }

  const desiredName = normalizeTrapRoomName(options.name || getTrapSpamName(guild.id) || 'trap-room');
  const madeNew = !channel;

  if (channel) {
    if (desiredName && channel.name !== desiredName) {
      try {
        await channel.setName(desiredName, 'DockeDock spam trap: room name updated');
      } catch (error) {
        log.debug('Could not rename the trap room', error);
      }
    }
  } else {
    try {
      channel = await guild.channels.create({
        name: desiredName,
        type: ChannelType.GuildText,
        topic: 'Write here and you will be banned. This is a spam trap.',
        reason: 'DockeDock spam trap room',
      });
    } catch (error) {
      throw new UserError(`The trap room could not be created: ${friendlyDiscordError(error)}`);
    }
  }

  setTrapSpamName(guild.id, desiredName);
  setTrapSpamChannelId(guild.id, channel.id);
  invalidateTrapConfig(guild.id);

  // Post the warning once per activation (reuse the existing message when possible).
  const warning = buildTrapWarningCard(guild, channel);
  let warningMessageId = getTrapSpamWarningMessageId(guild.id);
  let warningSent = false;
  if (warningMessageId) {
    try {
      const existingMessage = await channel.messages.fetch(warningMessageId);
      if (existingMessage) {
        await existingMessage.edit(payloadFromCard(warning));
        warningSent = true;
      }
    } catch {
      warningMessageId = null;
    }
  }
  if (!warningSent) {
    try {
      const sent = await channel.send(payloadFromCard(warning));
      warningMessageId = sent?.id || null;
      warningSent = true;
    } catch (error) {
      log.debug('Could not post the trap warning', error);
    }
  }
  setTrapSpamWarningMessageId(guild.id, warningMessageId);

  // Every room in the trap should be clean: messages posted before activation stay
  // where they are (they are old and harmless).
  const activatedAt = Date.now();
  setTrapSpamActivatedAt(guild.id, activatedAt);
  setTrapEnabled(guild.id, 'spam', true);
  invalidateTrapConfig(guild.id);

  return { channel, madeNew, activatedAt, name: desiredName };
}

/** Replace invalid room names with a safe Discord channel name. */
function normalizeTrapRoomName(input) {
  let name = String(input ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9_-]/g, '')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (name.length < 2) name = 'trap-room';
  return name.slice(0, 90);
}

/** Delete the decoy trap room and disable the spam trap. */
async function deleteSpamTrap(guild) {
  const channelId = getTrapSpamChannelId(guild.id);
  let deleted = false;
  if (channelId) {
    let channel = guild.channels.cache.get(channelId);
    if (!channel) {
      try {
        channel = await guild.channels.fetch(channelId);
      } catch {
        channel = null;
      }
    }
    if (channel) {
      try {
        await channel.delete('DockeDock spam trap removed');
        deleted = true;
      } catch (error) {
        log.warn('Could not delete the trap room', error);
      }
    }
  }
  setTrapSpamChannelId(guild.id, null);
  setTrapSpamActivatedAt(guild.id, 0);
  setTrapSpamWarningMessageId(guild.id, null);
  setTrapEnabled(guild.id, 'spam', false);
  invalidateTrapConfig(guild.id);
  return { deleted };
}

/**
 * v1.4: the Trap Room message was rebuilt into a simple stats card:
 * how many members were banned, how many messages were deleted, and the
 * latest ban log entries. It reads the live counters, so it is re-rendered
 * every time a trap acts (see refreshTrapRoomCard).
 */
function buildTrapWarningCard(guild, channel) {
  const stats = getTrapStats(guild.id);
  const gid = guild?.id || null;
  const shield = icon('shield', gid);
  const trash = icon('trash', gid);
  const deny = icon('deny', gid);
  const statsIcon = icon('stats', gid);

  const statLines = [
    `${shield ? `${shield} ` : ''}**Members Banned**: ${stats.bans}`,
    `${trash ? `${trash} ` : ''}**Messages Deleted**: ${stats.messages}`,
  ];
  if (stats.failed) statLines.push(`${deny ? `${deny} ` : ''}**Failed Bans**: ${stats.failed}`);

  const logRows = listTrapLog(guild.id, 5);
  const logLines = logRows.map(row => {
    const label = TRAP_ACTION_LABELS[row.action] || 'Action';
    const mark = row.action === 'ban' ? shield : row.action === 'failed' ? deny : row.action === 'delete' ? trash : '';
    const who = row.username ? `${escapeText(row.username, 40)} (\`${row.user_id || 'unknown'}\`)` : `\`${row.user_id || 'unknown'}\``;
    const when = row.created_at ? ` • <t:${Math.floor(Number(row.created_at) / 1000)}:R>` : '';
    const detail = row.detail ? ` — ${escapeText(row.detail, 60)}` : '';
    return `${mark ? `${mark} ` : ''}**${label}** — ${who}${detail}${when}`;
  });

  // v1.5: the title only carries the Docke emoji; the 3D icons live in the
  // Stats block below (no icon prefix on the intro line, so the shield is not
  // repeated twice in the same card).
  return card({
    type: 'warning',
    title: 'Docke Trap Room',
    body: `> This room is a **spam trap** in **${escapeText(guild.name, 100)}**. Writing here gets you **banned**, and your messages are deleted.`,
    blocks: [
      `${statsIcon ? `${statsIcon} ` : ''}**Stats**\n${statLines.join('\n')}`,
      `**Ban Log**\n${logLines.length ? logLines.join('\n') : '-# No bans recorded yet.'}`,
      '-# Do not write in this room unless you are staff testing the trap.',
    ],
    timestamp: true,
  });
}

/** Look up the trap room channel (cache first, then fetch). */
async function resolveTrapChannel(guild, channelId) {
  if (!guild || !channelId) return null;
  let channel = guild.channels?.cache?.get?.(channelId) || null;
  if (!channel && typeof guild.channels?.fetch === 'function') {
    try {
      channel = await guild.channels.fetch(channelId);
    } catch {
      channel = null;
    }
  }
  return channel;
}

/**
 * Re-render the Trap Room message after a trap action so its stats and ban
 * log stay current. Best-effort: never throws, does nothing when the trap
 * room or its message is not stored.
 */
async function refreshTrapRoomCard(guild) {
  try {
    const guildId = guild?.id;
    if (!guildId) return false;
    const channelId = getTrapSpamChannelId(guildId);
    const messageId = getTrapSpamWarningMessageId(guildId);
    if (!channelId || !messageId) return false;
    const channel = await resolveTrapChannel(guild, channelId);
    if (!channel?.messages?.fetch) return false;
    let message = null;
    try {
      message = await channel.messages.fetch(messageId);
    } catch {
      message = null;
    }
    if (!message || typeof message.edit !== 'function') return false;
    await message.edit(payloadFromCard(buildTrapWarningCard(guild, channel)));
    return true;
  } catch (error) {
    log.debug('Could not refresh the Trap Room message', error);
    return false;
  }
}

/** Persist trap counters + the ban-log entry. Never throws. */
function recordTrapAction(guild, entry = {}) {
  const guildId = guild?.id;
  if (!guildId) return;
  try {
    const deltas = {};
    if (entry.banned) deltas.bans = 1;
    if (entry.kicked) deltas.kicks = 1;
    if (entry.messages) deltas.messages = Number(entry.messages) || 0;
    if (entry.failed) deltas.failed = 1;
    if (Object.keys(deltas).length) bumpTrapStats(guildId, deltas);
    if (entry.action) {
      addTrapLog(guildId, {
        userId: entry.member?.id || null,
        username: entry.member?.user?.username || entry.member?.username || 'Unknown',
        action: entry.action,
        detail: entry.detail || null,
      });
    }
  } catch (error) {
    log.debug('Could not record the trap action', error);
  }
}

/**
 * v1.4: ban a trap offender (temporary, lifted automatically) and store the
 * temporary ban. Returns `{ ok, expiresAt, durationSeconds }` on success or
 * `{ ok: false, error }` with a human-friendly reason when the bot cannot ban.
 */
async function banTrapMember(guild, member, reason) {
  const me = guild?.members?.me;
  if (!me) return { ok: false, error: 'I am not in this server.' };
  if (!member?.id) return { ok: false, error: 'That member could not be resolved.' };
  if (member.id === guild.ownerId) return { ok: false, error: 'I cannot ban the server owner.' };
  if (member.id === me.id) return { ok: false, error: 'I cannot ban myself.' };
  if (!hasPermission(me, PermissionFlagsBits.BanMembers)) {
    return { ok: false, error: 'I am missing the **Ban Members** permission.' };
  }
  if (!botAbove(guild, member)) {
    return { ok: false, error: "My highest role is not above that member's highest role." };
  }
  if (typeof guild.members?.ban !== 'function') {
    return { ok: false, error: 'I cannot ban members in this server.' };
  }
  const durationSeconds = clampHackersDuration(getHackersBanDurationSeconds(guild.id));
  const expiresAt = Date.now() + durationSeconds * 1000;
  try {
    markOwnAction(guild.id, 'ban', member.id);
    await guild.members.ban(member.id, {
      reason: `${reason} (temporary ${formatDuration(durationSeconds)})`,
      deleteMessageSeconds: 0,
    });
    addTempBan(guild.id, member.id, expiresAt, reason, guild.client?.user?.id || null);
    return { ok: true, expiresAt, durationSeconds };
  } catch (error) {
    log.warn('Trap ban failed', error);
    return { ok: false, error: friendlyDiscordError(error) };
  }
}

/**
 * v1.4: try to ban the offender; on failure delete their recent messages and
 * post the "Docke failed" notice. Returns
 * `{ banned, failed, error, messagesDeleted }`.
 */
async function banOrFail(guild, member, { reason, channel, source, alreadyDeleted = 0, cleanupChannel = null, since = 0 } = {}) {
  const result = await banTrapMember(guild, member, reason);
  if (result.ok) return { banned: true, failed: false, error: null, messagesDeleted: 0, expiresAt: result.expiresAt, durationSeconds: result.durationSeconds };
  const error = result.error || 'The ban could not be completed.';
  let extraDeleted = 0;
  const targetChannel = cleanupChannel || channel;
  if (targetChannel && typeof targetChannel.messages?.fetch === 'function') {
    extraDeleted = await deleteRecentMessagesByAuthor(targetChannel, member.id, 20, { since });
  }
  await sendBanFailedNotice(guild, member, {
    channel,
    error,
    deleted: alreadyDeleted + extraDeleted,
    source,
  });
  return { banned: false, failed: true, error, messagesDeleted: extraDeleted };
}

/** Delete the recent messages of one author in a channel (used after a failed ban). */
async function deleteRecentMessagesByAuthor(channel, userId, limit = 20, options = {}) {
  let deleted = 0;
  if (!channel?.messages?.fetch || !userId) return 0;
  const since = Number(options.since) || 0;
  try {
    const fetched = await channel.messages.fetch({ limit, cache: false });
    for (const candidate of fetched?.values?.() || []) {
      if (!candidate || candidate.author?.id !== userId) continue;
      // Never touch messages older than the trap activation / filter cutoff.
      if (since && candidate.createdTimestamp && candidate.createdTimestamp < since) continue;
      // eslint-disable-next-line no-await-in-loop
      if (await deleteMessageSafe(candidate)) deleted += 1;
    }
  } catch (error) {
    log.debug('Could not delete messages after a failed ban', error);
  }
  return deleted;
}

/**
 * v1.4: "Docke failed" notice. Posted in the channel (so the offender sees it)
 * and sent by direct message when possible. The offender's messages are
 * already deleted before this runs.
 */
async function sendBanFailedNotice(guild, member, { channel, error, deleted, source } = {}) {
  const name = escapeText(member?.user?.username || member?.username || 'Unknown', 64);
  const memberId = member?.id || 'unknown';
  const gid = guild?.id || null;
  const publicCard = card({
    type: 'error',
    title: 'Docke Failed',
    icon: 'deny',
    iconGuild: gid,
    body: `> **Docke failed** to ban **${name}** (\`${memberId}\`). Their messages were deleted instead.`,
    blocks: [
      kvLines([
        ['Source', source || 'Trap'],
        ['Reason', error || 'The ban could not be completed.'],
        ['Messages Deleted', `${deleted ?? 0}`],
      ]),
      '-# Give me **Ban Members** and make sure my role is higher than that member, then the ban will work.',
    ],
    timestamp: true,
  });
  let delivered = false;
  if (typeof channel?.send === 'function') {
    try {
      await channel.send(payloadFromCard(publicCard));
      delivered = true;
    } catch (sendError) {
      log.debug('Could not post the Docke failed notice', sendError);
    }
  }
  // Tell the member directly too (best-effort; closed DMs are ignored).
  const dmTarget = typeof member?.send === 'function' ? member : typeof member?.user?.send === 'function' ? member.user : null;
  if (dmTarget) {
    try {
      const dm = card({
        type: 'error',
        title: 'Docke Failed',
        icon: 'deny',
        iconGuild: gid,
        body: `> I could not ban you from **${escapeText(guild?.name || 'the server', 100)}**, so your messages were removed instead.`,
        blocks: [kvLines([['Reason', error || 'The ban could not be completed.']])],
        timestamp: true,
      });
      await dmTarget.send(payloadFromCard(dm));
    } catch {
      // DMs closed: not an error.
    }
  }
  return delivered;
}

/** Handle a message inside the spam trap room. Returns true when action was taken. */
async function handleSpamTrapMessage(message) {
  const guild = message.guild;
  if (!guild || !message.member) return false;
  const cfg = trapConfig(guild.id);
  if (!cfg.spamEnabled) return false;

  const channelId = cfg.spamChannelId;
  if (!channelId || message.channelId !== channelId) return false;

  const activatedAt = getTrapSpamActivatedAt(guild.id);
  // Never touch old messages that predate the trap activation.
  if (activatedAt && message.createdTimestamp < activatedAt) return false;

  // Staff cannot accidentally trigger the trap.
  const member = message.member;
  if (
    hasPermission(member, PermissionFlagsBits.ManageMessages) ||
    hasPermission(member, PermissionFlagsBits.Administrator) ||
    member.id === guild.ownerId
  ) {
    return false;
  }

  // Delete the new message(s) first.
  let deleted = await deleteMessageSafe(message);
  if (!deleted) {
    try {
      const channel = message.channel;
      await channel.messages.delete(message.id).catch(() => {});
      deleted = true;
    } catch {
      deleted = false;
    }
  }

  // v1.4: ban once per user (dedupe across rapid messages). If the bot
  // cannot ban, the offender's messages are deleted and a "Docke failed"
  // notice is posted instead (banOrFail).
  const marker = key(guild.id, member.id);
  let banned = false;
  let failed = false;
  let failReason = null;
  const previous = trapKickMarks.get(marker);
  if (!previous || Date.now() - previous > SPAM_KICK_DEDUPE_MS) {
    trapKickMarks.set(marker, Date.now());
    if (trapKickMarks.size > 2000) {
      for (const [k, ts] of trapKickMarks) {
        if (Date.now() - ts > SPAM_KICK_DEDUPE_MS) trapKickMarks.delete(k);
      }
    }
    const outcome = await banOrFail(guild, member, {
      reason: SPAM_KICK_REASON,
      channel: message.channel,
      source: 'Spam trap room',
      alreadyDeleted: deleted ? 1 : 0,
      since: activatedAt || 0,
    });
    banned = outcome.banned;
    failed = outcome.failed;
    failReason = outcome.error;
  }

  // Stats + ban log for the Trap Room message.
  recordTrapAction(guild, {
    member,
    banned,
    messages: deleted ? 1 : 0,
    failed,
    action: banned ? 'ban' : failed ? 'failed' : null,
    detail: banned ? 'Spam trap room' : failed ? failReason : null,
  });

  await logEvent(guild, {
    type: 'warning',
    title: 'Triggered Spam Trap',
    blocks: [
      kvBlock([
        ['Member', userLine(member.user)],
        ['Channel', `<#${channelId}>`],
        ['Message', `\`\`\`\n${escapeText(String(message.content || '').slice(0, 200), 200)}\n\`\`\``],
        ['Message Deleted', deleted ? 'Yes' : 'No'],
        ['Action', banned ? 'Member banned (temporary)' : failed ? `Ban failed — ${failReason}` : 'Member was already handled recently'],
        ['Maybe Compromised Account', 'Yes — check this account'],
      ]),
    ],
    dedupeKey: `trap-spam:${guild.id}:${member.id}:${Math.floor(Date.now() / 5000)}`,
  });

  flaggedSpammers.set(marker, {
    expiresAt: Date.now() + SPAM_TRAP_RETURN_WINDOW_MS,
    reason: SPAM_KICK_REASON,
    banned,
    kicked: banned,
    lastKickAt: banned ? Date.now() : 0,
  });

  // Keep the Trap Room stats card current.
  if (banned || failed || deleted) await refreshTrapRoomCard(guild);
  return true;
}

/**
 * Members flagged by the spam trap are banned and any NEW message they post is
 * removed while the flag is active. Old messages are never touched.
 */
async function handleFlaggedSpammer(message) {
  const guild = message.guild;
  if (!guild || !message.member) return false;
  if (!trapConfig(guild.id).spamEnabled) return false;
  const member = message.member;
  if (
    hasPermission(member, PermissionFlagsBits.ManageMessages) ||
    hasPermission(member, PermissionFlagsBits.Administrator) ||
    member.id === guild.ownerId ||
    message.author?.bot
  ) {
    return false;
  }

  const marker = key(guild.id, member.id);
  const flag = flaggedSpammers.get(marker);
  if (!flag) return false;
  if (flag.expiresAt <= Date.now()) {
    flaggedSpammers.delete(marker);
    return false;
  }
  // Only act on new messages (a day-old message is left alone).
  if (message.createdTimestamp && Date.now() - message.createdTimestamp > IMAGE_SPREAD_WINDOW_MS) return false;

  const deleted = await deleteMessageSafe(message);
  let banned = false;
  let failed = false;
  let failReason = null;
  if (!flag.lastKickAt || Date.now() - flag.lastKickAt > 30 * 1000) {
    const outcome = await banOrFail(guild, member, {
      reason: SPAM_FOLLOWUP_KICK_REASON,
      channel: message.channel,
      source: 'Spam trap follow-up',
      alreadyDeleted: deleted ? 1 : 0,
    });
    banned = outcome.banned;
    failed = outcome.failed;
    failReason = outcome.error;
    if (banned) {
      flag.banned = true;
      flag.kicked = true;
    }
    // Also throttle a failed attempt so the notice is not spammed.
    if (banned || failed) flag.lastKickAt = Date.now();
  }
  recordTrapAction(guild, {
    member,
    banned,
    messages: deleted ? 1 : 0,
    failed,
    action: banned ? 'ban' : failed ? 'failed' : null,
    detail: banned ? 'Follow-up message' : failed ? failReason : null,
  });
  await logEvent(guild, {
    type: 'warning',
    title: 'Triggered Spam Trap Again',
    blocks: [
      kvBlock([
        ['Member', userLine(member.user)],
        ['Channel', `<#${message.channelId}>`],
        ['Message Deleted', deleted ? 'Yes' : 'No'],
        ['Action', banned ? 'Member banned again (temporary)' : failed ? `Ban failed — ${failReason}` : 'Message removed; member still flagged'],
        ['Flag Expires', `<t:${Math.floor(flag.expiresAt / 1000)}:R>`],
      ]),
    ],
    dedupeKey: `trap-spam-follow:${guild.id}:${member.id}:${Math.floor(Date.now() / 5000)}`,
  });
  if (banned || failed || deleted) await refreshTrapRoomCard(guild);
  return true;
}

async function deleteMessageSafe(message) {
  try {
    await message.delete();
    return true;
  } catch {
    return false;
  }
}

// ------------------------------------------------------------- mrbest trap

/**
 * Track images sent by a user. When they hit the burst threshold (4 images in a
 * short burst, or 4 images scattered across rooms), the "mrbest trap" fires:
 * the messages are removed and the author is banned.
 */
async function handleMrbestMessage(message) {
  const guild = message.guild;
  if (!guild || !message.member) return { action: 'skip' };
  if (!trapConfig(guild.id).mrbestEnabled) return { action: 'disabled' };

  const member = message.member;
  if (
    hasPermission(member, PermissionFlagsBits.ManageMessages) ||
    hasPermission(member, PermissionFlagsBits.Administrator) ||
    member.id === guild.ownerId ||
    message.author?.bot
  ) {
    return { action: 'skip' };
  }

  const images = countImages(message);
  if (!images) return { action: 'no-images' };

  const marker = key(guild.id, member.id);
  const now = message.createdTimestamp || Date.now();
  let burst = imageBursts.get(marker);
  if (!burst) {
    burst = [];
    imageBursts.set(marker, burst);
  }
  for (let i = 0; i < Math.min(images, IMAGE_BURST_THRESHOLD + 2); i += 1) burst.push(now);
  while (burst.length && burst[0] < now - IMAGE_SPREAD_WINDOW_MS) burst.shift();
  if (imageBursts.size > 2000) {
    for (const [k, list] of imageBursts) {
      if (!list.length || list[list.length - 1] < now - IMAGE_SPREAD_WINDOW_MS) imageBursts.delete(k);
    }
  }

  const inBurst = burst.filter(ts => now - ts <= IMAGE_BURST_WINDOW_MS).length;
  const spread = burst.length;
  const triggered = inBurst >= IMAGE_BURST_THRESHOLD || spread >= IMAGE_BURST_THRESHOLD;
  if (!triggered) return { action: 'tracked', images: burst.length };

  // One action per cooldown window per user.
  const lastAction = lastMrbestAction.get(marker) || 0;
  if (now - lastAction < MRBEST_KICK_COOLDOWN_MS) return { action: 'cooldown' };
  lastMrbestAction.set(marker, now);
  if (lastMrbestAction.size > 2000) {
    for (const [k, ts] of lastMrbestAction) {
      if (now - ts > MRBEST_KICK_COOLDOWN_MS) lastMrbestAction.delete(k);
    }
  }
  imageBursts.delete(marker);

  // Delete the image-spam messages in this channel.
  const deleted = await deleteRecentImageMessages(message, member.id);
  const outcome = await banOrFail(guild, member, {
    reason: MRBEST_KICK_REASON,
    channel: message.channel,
    cleanupChannel: message.channel,
    source: 'Mrbest trap',
    alreadyDeleted: 0,
  });
  const banned = outcome.banned;
  const kicked = banned;
  lastMrbestAction.set(marker, now);

  recordTrapAction(guild, {
    member,
    banned,
    messages: deleted,
    failed: outcome.failed,
    action: banned ? 'ban' : outcome.failed ? 'failed' : null,
    detail: banned ? 'Image spam' : outcome.failed ? outcome.error : null,
  });

  await logEvent(guild, {
    type: 'warning',
    title: 'Triggered Mrbest Trap',
    blocks: [
      kvBlock([
        ['Member', userLine(member.user)],
        ['Channel', `<#${message.channelId}>`],
        ['Trigger', `${inBurst >= IMAGE_BURST_THRESHOLD ? `${inBurst} images in a burst` : `${spread} images across rooms`}`],
        ['Images', `${images} in the triggering message`],
        ['Messages Deleted', `${deleted}`],
        ['Action', banned ? 'Member banned (temporary)' : `Ban failed — ${outcome.error || 'check my permissions'}`],
        ['Detected Content', 'Fake receipts / fake money proof spam'],
      ]),
    ],
    dedupeKey: `trap-mrbest:${guild.id}:${member.id}:${Math.floor(now / 5000)}`,
  });
  if (banned || outcome.failed || deleted) await refreshTrapRoomCard(guild);
  return { action: 'triggered', deleted, banned, kicked, failed: outcome.failed, images: spread };
}

function countImages(message) {
  let count = 0;
  try {
    if (message.attachments?.size) {
      for (const attachment of message.attachments.values()) {
        const type = String(attachment.contentType || '').toLowerCase();
        if (type.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp|avif)(?:$|\?)/i.test(attachment.name || attachment.url || '')) {
          count += 1;
        }
      }
    }
    const embeds = Array.isArray(message.embeds) ? message.embeds : [];
    for (const embed of embeds) {
      if (embed?.image?.url || embed?.thumbnail?.url) count += 1;
    }
    const urls = String(message.content || '').match(/https?:\/\/[^\s<>"']+\.(?:png|jpe?g|webp|gif)(?:\?[^\s<>"']*)?/gi) || [];
    count += urls.length;
  } catch {
    // ignore malformed message shapes
  }
  return count;
}

async function deleteRecentImageMessages(message, userId) {
  let deleted = 0;
  try {
    const fetched = await message.channel.messages.fetch({ limit: 30, cache: false });
    const cutoff = Date.now() - IMAGE_SPREAD_WINDOW_MS;
    const targets = fetched.filter(candidate => {
      if (!candidate || candidate.author?.id !== userId) return false;
      const ts = candidate.createdTimestamp || 0;
      if (ts && ts < cutoff) return false;
      return countImages(candidate) > 0;
    });
    for (const candidate of targets.values()) {
      // eslint-disable-next-line no-await-in-loop
      const ok = await deleteMessageSafe(candidate);
      if (ok) deleted += 1;
    }
  } catch (error) {
    log.debug('Could not clean up mrbest image messages', error);
  }
  return deleted;
}

// ------------------------------------------------------------ hackers trap

/** NSFW / other-server invite detection for the hackers trap. */
function detectHackersContent(message) {
  const content = String(message.content || '');
  const invites = extractInviteCandidates(content);
  const hasNsfwUrl = NSFW_URL_PATTERN.test(content);
  const hasNsfwAttachment = isNsfwMarked(message);
  return { invites, hasNsfwUrl, hasNsfwAttachment };
}

function isNsfwMarked(message) {
  try {
    // NSFW-flagged attachments or a message posted in an age-restricted channel.
    if (message.channel?.nsfw) {
      const attachments = message.attachments?.size || 0;
      if (attachments > 0) return true;
    }
  } catch {
    // ignore
  }
  return false;
}

/**
 * Run the hackers trap on a message. Confirmed invite links (not trusted, not
 * this server) or NSFW links get the message deleted and the author receives a
 * TEMPORARY ban that is lifted automatically.
 */
async function handleHackersMessage(message, client) {
  const guild = message.guild;
  if (!guild || !message.member) return { action: 'skip' };
  if (!trapConfig(guild.id).hackersEnabled) return { action: 'disabled' };

  const member = message.member;
  if (
    hasPermission(member, PermissionFlagsBits.ManageMessages) ||
    hasPermission(member, PermissionFlagsBits.Administrator) ||
    member.id === guild.ownerId ||
    message.author?.bot
  ) {
    return { action: 'skip' };
  }

  const detected = detectHackersContent(message);
  if (!detected.invites.length && !detected.hasNsfwUrl && !detected.hasNsfwAttachment) {
    return { action: 'clean' };
  }

  // Validate invite links; only Discord-confirmed invitations count, and
  // invites staff marked as trusted are never treated as an attack.
  let confirmed = [];
  let inconclusive = [];
  if (detected.invites.length && client) {
    const result = await validateCandidates(client, detected.invites);
    confirmed = result.confirmed.filter(entry => {
      const rawCode = entry.candidate.code;
      const resolvedCode = String(entry.result.code || '').toLowerCase();
      return !isTrustedInvite(guild.id, rawCode) && !isTrustedInvite(guild.id, resolvedCode);
    });
    inconclusive = result.inconclusive;
  }

  const suspicious = confirmed.length > 0 || detected.hasNsfwUrl || detected.hasNsfwAttachment;
  if (!suspicious) {
    return { action: inconclusive.length ? 'inconclusive' : 'clean' };
  }

  // Delete the message and ban the compromised account temporarily.
  const deleted = await deleteMessageSafe(message);

  // v1.4: shared ban path — a failed ban deletes the offender's recent
  // messages and posts the "Docke failed" notice instead.
  const outcome = await banOrFail(guild, member, {
    reason: HACKERS_BAN_REASON,
    channel: message.channel,
    source: 'Hackers trap',
    alreadyDeleted: deleted ? 1 : 0,
  });
  const banned = outcome.banned;
  const failed = outcome.failed;
  const banReason = outcome.error || 'The ban could not be completed.';
  const expiresAt = outcome.expiresAt || 0;
  const durationSeconds = outcome.durationSeconds || clampHackersDuration(getHackersBanDurationSeconds(guild.id));

  const reasons = [];
  if (confirmed.length) {
    reasons.push(`other server invite(s): ${confirmed.map(entry => `\`${escapeText(entry.result.code || entry.candidate.code, 40)}\``).join(', ')}`);
  }
  if (detected.hasNsfwUrl || detected.hasNsfwAttachment) reasons.push('NSFW link/content');

  recordTrapAction(guild, {
    member,
    banned,
    messages: deleted ? 1 : 0,
    failed,
    action: banned ? 'ban' : failed ? 'failed' : null,
    detail: banned ? 'Hackers trap' : failed ? banReason : null,
  });

  await logEvent(guild, {
    type: 'warning',
    title: 'Triggered Hackers Trap',
    blocks: [
      kvBlock([
        ['Member', userLine(member.user)],
        ['Channel', `<#${message.channelId}>`],
        ['Reason', reasons.join(' • ') || 'Suspicious content'],
        ['Message Deleted', deleted ? 'Yes' : 'No'],
        ['Action', banned ? `Temporary ban for ${formatDuration(durationSeconds)} (lifted automatically)` : `Ban failed — ${banReason}`],
        ['Unban', banned ? `<t:${Math.floor(expiresAt / 1000)}:R>` : undefined],
        ['Maybe Compromised Account', 'Yes — check this account'],
      ]),
    ],
    dedupeKey: `trap-hackers:${guild.id}:${member.id}:${Math.floor(Date.now() / 5000)}`,
  });

  if (banned || failed || deleted) await refreshTrapRoomCard(guild);
  return { action: banned ? 'banned' : 'deleted', deleted, banned, failed, error: failed ? banReason : null, expiresAt, durationSeconds };
}

function clampHackersDuration(seconds) {
  const value = safeInt(seconds, HACKERS_DEFAULT_BAN_SECONDS);
  if (value < 60) return HACKERS_DEFAULT_BAN_SECONDS;
  return Math.min(value, HACKERS_MAX_BAN_SECONDS);
}

// ------------------------------------------------------- temporary bans

function isTempBanned(guildId, userId) {
  const record = getTempBan(guildId, userId);
  if (!record) return null;
  if (Number(record.expires_at) <= Date.now()) return null;
  return record;
}

/**
 * Lift every expired temporary ban. Runs on an interval; safe to call often.
 * Returns the list of `{ guildId, userId }` entries that were unbanned.
 */
async function processExpiredTempBans(client) {
  if (!client) return [];
  let records;
  try {
    records = listAllTempBans() || [];
  } catch {
    return [];
  }
  if (!records.length) return [];
  const now = Date.now();
  const lifted = [];
  for (const record of records) {
    if (Number(record.expires_at) > now) continue;
    const guildId = record.guild_id;
    const userId = record.user_id;
    let guild = client.guilds?.cache?.get(guildId) || null;
    if (!guild && typeof client.guilds?.fetch === 'function') {
      try {
        // eslint-disable-next-line no-await-in-loop
        guild = await client.guilds.fetch(guildId);
      } catch (error) {
        const code = Number(error?.code);
        // 10004: Unknown Guild — the bot is no longer in that server.
        if (code === 10004) {
          removeTempBan(guildId, userId);
          continue;
        }
        guild = null;
      }
    }
    let ok = false;
    let retry = false;
    if (!guild) {
      // The server is still loading (or temporarily unavailable): retry next cycle.
      retry = true;
    } else {
      try {
        // eslint-disable-next-line no-await-in-loop
        await guild.members.unban(userId, 'DockeDock hackers trap: temporary ban expired');
        ok = true;
      } catch (error) {
        const code = Number(error?.code);
        // 10026: Unknown Ban / 10007: Unknown Member — already removed is a
        // success for our purposes. Anything else is retried next cycle.
        ok = code === 10026 || code === 10007;
        retry = !ok;
      }
    }
    if (!retry) removeTempBan(guildId, userId);
    lifted.push({ guildId, userId, unbanned: ok, retry });
    if (guild && !retry) {
      // eslint-disable-next-line no-await-in-loop
      await logEvent(guild, {
        type: 'success',
        title: 'Lifted Temporary Ban',
        body: `> <@${userId}> was unbanned automatically.`,
        blocks: [
          kvBlock([
            ['User ID', `\`${userId}\``],
            ['Reason', record.reason || HACKERS_BAN_REASON],
            ['Type', 'Temporary ban (hackers trap)'],
          ]),
        ],
        dedupeKey: `tempban-expired:${guildId}:${userId}:${Math.floor(now / 60000)}`,
      });
    }
  }
  return lifted;
}

let expiryTimer = null;
function startTempBanWatcher(client) {
  if (expiryTimer) clearInterval(expiryTimer);
  expiryTimer = setInterval(() => {
    processExpiredTempBans(client).catch(error => log.warn('Temporary ban watcher failed', error));
  }, 20 * 1000);
  if (typeof expiryTimer.unref === 'function') expiryTimer.unref();
  // Run once at startup so bans that expired while offline are cleared.
  setTimeout(() => {
    processExpiredTempBans(client).catch(() => {});
  }, 5 * 1000).unref?.();
  return expiryTimer;
}

function listGuildTempBans(guildId) {
  return (listTempBans(guildId) || []).map(record => ({
    userId: record.user_id,
    expiresAt: Number(record.expires_at) || 0,
    expired: Number(record.expires_at) <= Date.now(),
    reason: record.reason || '',
  }));
}

// ------------------------------------------------ message router for traps

/**
 * Router called from messageCreate after prefix commands are handled.
 * Returns the name of the trap that acted on the message, or null.
 */
async function handleTrapRoomMessage(message) {
  const guild = message.guild;
  if (!guild || !message.member) return false;
  try {
    return await handleSpamTrapMessage(message);
  } catch (error) {
    log.error('Spam trap handler failed', error);
    return false;
  }
}

async function handleTrapMessage(message) {
  const guild = message.guild;
  if (!guild || !message.member) return null;

  try {
    // A member flagged by the spam trap (banned, possibly rejoined) keeps
    // getting their new messages removed and is banned again while flagged.
    if (await handleFlaggedSpammer(message)) return 'spam';
  } catch (error) {
    log.error('Flagged spammer handler failed', error);
  }
  try {
    const result = await handleMrbestMessage(message);
    if (result && result.action === 'triggered') return 'mrbest';
  } catch (error) {
    log.error('Mrbest trap handler failed', error);
  }
  try {
    const result = await handleHackersMessage(message, message.client);
    if (result && (result.action === 'banned' || result.action === 'deleted')) return 'hackers';
  } catch (error) {
    log.error('Hackers trap handler failed', error);
  }
  return null;
}

function trapStatus(guildId) {
  const spamChannel = getTrapSpamChannelId(guildId);
  return {
    spam: {
      enabled: isTrapEnabled(guildId, 'spam'),
      channelId: spamChannel,
      name: getTrapSpamName(guildId),
      activatedAt: getTrapSpamActivatedAt(guildId),
    },
    mrbest: { enabled: isTrapEnabled(guildId, 'mrbest') },
    hackers: {
      enabled: isTrapEnabled(guildId, 'hackers'),
      banSeconds: clampHackersDuration(getHackersBanDurationSeconds(guildId)),
    },
    tempBans: listGuildTempBans(guildId),
  };
}

/**
 * The `.traps` panel.
 *
 * v1.3: the six panel buttons were replaced by one select menu ("dropdown")
 * plus a single Refresh button. The old `traps:*` button ids still work as a
 * fallback so already-posted panels keep functioning.
 */
function renderTrapPanel(guild, notice) {
  const status = trapStatus(guild.id);
  const activeTempBans = status.tempBans.filter(entry => !entry.expired).length;
  const blocks = [];
  if (notice) blocks.push(notice);

  // v1.5: kvLines wraps labels in backticks, so the icon mentions must sit in
  // front of the backticked label (never inside it) to render as real emojis.
  const mark = key => {
    const glyph = guildIcon(guild.id, key);
    return glyph ? `${glyph} ` : '';
  };
  // Dropdown option emojis must be the bare mention (no trailing space).
  const optionMark = key => guildIcon(guild.id, key) || undefined;
  const statusLines = [
    `${mark('shield')}\`Spam Trap\`  ${status.spam.enabled ? `Enabled • <#${status.spam.channelId || 'unknown'}>` : 'Disabled'}`,
    `\`Spam Trap Room\`  ${status.spam.name ? `\`${escapeText(status.spam.name, 60)}\`` : 'Not created yet'}`,
    `${mark('deny')}\`Mrbest Trap\`  ${status.mrbest.enabled ? 'Enabled • bans after 4 images in a burst or spread across rooms' : 'Disabled'}`,
    `${mark('deny')}\`Hackers Trap\`  ${status.hackers.enabled ? `Enabled • temporary ban (${formatDuration(status.hackers.banSeconds)})` : 'Disabled'}`,
    `${mark('stats')}\`Active Temp Bans\`  ${activeTempBans}`,
  ];
  blocks.push(statusLines.join('\n'));

  const rows = [
    actionRow(
      select({
        id: 'traps:action',
        placeholder: 'Choose a trap or setting to change',
        options: [
          // v1.7: each dropdown option carries its 3D icon (when uploaded).
          {
            label: `A spams trap: ${status.spam.enabled ? 'Enabled' : 'Disabled'}`,
            value: 'spam',
            emoji: optionMark('shield'),
            description: status.spam.enabled
              ? 'Disable it and delete the trap room'
              : 'Create one decoy room and enable the spam trap',
          },
          {
            label: `A mrbest trap: ${status.mrbest.enabled ? 'Enabled' : 'Disabled'}`,
            value: 'mrbest',
            emoji: optionMark('warning'),
            description: 'Ban accounts that post 4+ images in a burst',
          },
          {
            label: `A hackers trap: ${status.hackers.enabled ? 'Enabled' : 'Disabled'}`,
            value: 'hackers',
            emoji: optionMark('deny'),
            description: 'Delete invites / NSFW links and apply a temporary ban',
          },
          {
            label: 'Trap Room Name',
            value: 'roomname',
            emoji: optionMark('gear'),
            description: status.spam.name ? `Current: ${escapeText(status.spam.name, 60)}` : 'Set the decoy room name',
          },
          {
            label: 'Trap Room Stats',
            value: 'stats',
            emoji: optionMark('stats'),
            description: 'Show the Trap Room message with bans, deleted messages and the ban log',
          },
          {
            label: 'Temp Ban Duration',
            value: 'duration',
            emoji: optionMark('clock'),
            description: `Current: ${formatDuration(status.hackers.banSeconds)} (max 7d)`,
          },
          {
            label: `Active Temp Bans: ${activeTempBans}`,
            value: 'tempbans',
            emoji: optionMark('lock'),
            description: 'Show temporary bans that are still active',
          },
        ],
      }),
    ),
    actionRow(button({ id: 'traps:refresh', label: 'Refresh Panel', style: ButtonStyle.Secondary })),
  ];

  return card({
    type: 'info',
    title: 'Docke Traps',
    icon: 'shield',
    iconGuild: guild.id,
    body: '> Choose a trap or setting from the dropdown. Traps only act on members without moderator permissions.',
    blocks: [
      ...blocks,
      '**How the traps work**\n**A spams trap** opens one decoy room. Anyone who writes there is banned (temporary ban) and their new message is deleted — old messages are kept. If I cannot ban them, their messages are deleted and a **Docke Failed** notice is posted.\n**A mrbest trap** bans accounts that spam 4+ images at once (fake receipts or fake money proof).\n**A hackers trap** deletes other-server invites and NSFW links and gives the account a temporary ban that is lifted automatically.',
    ],
    rows,
    timestamp: true,
  });
}

// ------------------------------------------------------- interactive panel

const panels = new Map(); // guildId -> { channelId, messageId, userId, expiresAt }
const PANEL_TTL_MS = 10 * 60 * 1000;

function rememberPanel(guildId, interaction) {
  panels.set(guildId, {
    channelId: interaction.channelId,
    messageId: interaction.message?.id || null,
    userId: interaction.user.id,
    expiresAt: Date.now() + PANEL_TTL_MS,
  });
  if (panels.size > 1000) {
    for (const [id, panel] of panels) {
      if (panel.expiresAt <= Date.now()) panels.delete(id);
    }
  }
}

function canUsePanel(interaction) {
  const member = interaction.member;
  return Boolean(
    member &&
      (hasPermission(member, PermissionFlagsBits.ManageGuild) ||
        hasPermission(member, PermissionFlagsBits.Administrator) ||
        member.id === interaction.guild?.ownerId),
  );
}

function assertCanUsePanel(interaction) {
  if (!canUsePanel(interaction)) {
    throw new UserError('You need the **Manage Server** permission to configure traps.', { title: 'Docke Error' });
  }
}

/** Show the active temporary bans in an ephemeral card. */
function tempBansCard(guildId) {
  const bans = listGuildTempBans(guildId).filter(entry => !entry.expired);
  const blocks = bans.length
    ? [
        kvBlock([
          [
            'Active Temporary Bans',
            bulletList(
              bans.slice(0, 20).map(entry => `<@${entry.userId}> (\`${entry.userId}\`) • expires <t:${Math.floor(entry.expiresAt / 1000)}:R>`),
              { maxChars: 900 },
            ),
          ],
          ['Count', `${bans.length}`],
        ]),
      ]
    : ['**Active Temporary Bans**\nNone. Every temporary ban was lifted or none were issued.'];
  return card({
    type: 'info',
    title: 'Docke Temp Bans',
    body: '> Temporary bans issued by the hackers trap. Each one is lifted automatically.',
    blocks,
    timestamp: true,
  });
}

/**
 * Apply a panel action and return the payload for the panel message.
 *
 * Never replies by itself: the caller has already acknowledged the
 * interaction (deferUpdate) so slow Discord calls can run safely here.
 */
async function runPanelAction(interaction, action) {
  const guild = interaction.guild;
  if (!guild) return null;

  if (action === 'spam') {
    const status = trapStatus(guild.id);
    if (status.spam.enabled) {
      const result = await deleteSpamTrap(guild);
      rememberPanel(guild.id, interaction);
      return renderTrapPanel(
        guild,
        result.deleted
          ? '> Spam trap disabled and the trap room was deleted.'
          : '> Spam trap disabled. The trap room was already gone.',
      );
    }
    const made = await createSpamTrap(guild, {});
    rememberPanel(guild.id, interaction);
    // Logging is best-effort and must never block the panel update.
    void logEvent(guild, {
      type: 'info',
      title: 'Changed Configuration',
      blocks: [
        kvBlock([
          ['Setting', 'Spam trap'],
          ['Value', 'Enabled'],
          ['Trap Room', `<#${made.channel.id}>`],
          ['Changed By', userLine(interaction.user)],
        ]),
      ],
    });
    return renderTrapPanel(
      guild,
      made.madeNew
        ? `> Spam trap enabled. One trap room was created: <#${made.channel.id}>`
        : `> Spam trap re-enabled on the existing trap room: <#${made.channel.id}>`,
    );
  }

  if (action === 'mrbest' || action === 'hackers') {
    const enabled = isEnabled(guild.id, action) === true;
    setEnabled(guild.id, action, !enabled);
    rememberPanel(guild.id, interaction);
    const label = action === 'mrbest' ? 'Mrbest trap' : 'Hackers trap';
    void logEvent(guild, {
      type: 'info',
      title: 'Changed Configuration',
      blocks: [
        kvBlock([
          ['Setting', label],
          ['Value', !enabled ? 'Enabled' : 'Disabled'],
          ['Changed By', userLine(interaction.user)],
        ]),
      ],
    });
    return renderTrapPanel(guild, `> **${label}** is now **${!enabled ? 'enabled' : 'disabled'}**.`);
  }

  if (action === 'refresh') {
    rememberPanel(guild.id, interaction);
    return renderTrapPanel(guild, null);
  }

  // v1.4: show (and refresh) the Trap Room stats message.
  if (action === 'stats') {
    const channelId = getTrapSpamChannelId(guild.id);
    const channel = await resolveTrapChannel(guild, channelId);
    if (!channel || !getTrapSpamWarningMessageId(guild.id)) {
      rememberPanel(guild.id, interaction);
      return renderTrapPanel(guild, '> Enable the spam trap first — there is no Trap Room message yet.');
    }
    const refreshed = await refreshTrapRoomCard(guild);
    rememberPanel(guild.id, interaction);
    return renderTrapPanel(
      guild,
      refreshed
        ? `> The Trap Room message was updated with the latest stats: <#${channelId}>`
        : `> I could not update the Trap Room message in <#${channelId}>. Check my permissions there.`,
    );
  }

  throw new UserError('Unknown trap action.');
}

/**
 * Panel button handler.
 *
 * Registered as `button: (interaction, parts) => handlePanelButton(interaction, parts)`
 * so the router payload `{ action, rest }` is unpacked here. In v1.2 the
 * function was registered directly with the wrong arity: every branch missed
 * and the interaction was never acknowledged, which is exactly the
 * "DockeDock didn't respond in time" error reported on the panel.
 */
async function handlePanelButton(interaction, parts = {}) {
  // The router passes `{ action, rest, payload }`; a plain string is accepted
  // too so old panels and direct calls keep working.
  const action = typeof parts === 'string' ? parts : parts.action;
  assertCanUsePanel(interaction);
  const guild = interaction.guild;
  if (!guild) return;

  if (action === 'roomname') {
    const current = getTrapSpamName(guild.id) || '';
    await interaction.showModal(buildRoomNameModal(current));
    return;
  }

  if (action === 'duration') {
    await interaction.showModal(buildDurationModal(clampHackersDuration(getHackersBanDurationSeconds(guild.id))));
    return;
  }

  if (action === 'tempbans') {
    await sendEphemeral(interaction, tempBansCard(guild.id));
    return;
  }

  // Everything else changes traps: acknowledge first, then work.
  await acknowledgeThenUpdate(interaction, {
    work: async () => runPanelAction(interaction, action),
  });
}

/** Panel select-menu handler (v1.3 dropdown). Mirrors the button handler. */
async function handlePanelSelect(interaction, parts = {}) {
  void parts;
  assertCanUsePanel(interaction);
  const guild = interaction.guild;
  if (!guild) return;
  const action = (interaction.values && interaction.values[0]) || 'refresh';

  if (action === 'roomname') {
    await handlePanelButton(interaction, { action: 'roomname', rest: [] });
    return;
  }
  if (action === 'duration') {
    await handlePanelButton(interaction, { action: 'duration', rest: [] });
    return;
  }
  if (action === 'tempbans') {
    await handlePanelButton(interaction, { action: 'tempbans', rest: [] });
    return;
  }

  await acknowledgeThenUpdate(interaction, {
    work: async () => runPanelAction(interaction, action),
  });
}

function buildRoomNameModal(current) {
  const modal = new ModalBuilder().setCustomId('traps:modal:roomname').setTitle('Trap Room Name');
  const input = new TextInputBuilder()
    .setCustomId('roomname')
    .setLabel('Room name (Owner can choose any name)')
    .setStyle(TextInputStyle.Short)
    .setRequired(false)
    .setMaxLength(90)
    .setPlaceholder('trap-room');
  if (current) input.setValue(String(current).slice(0, 90));
  modal.addComponents(actionRow(input));
  return modal;
}

function buildDurationModal(currentSeconds) {
  const modal = new ModalBuilder().setCustomId('traps:modal:duration').setTitle('Temporary Ban Duration');
  const input = new TextInputBuilder()
    .setCustomId('duration')
    .setLabel('Duration like 30m, 6h, 1d (max 7d)')
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(16)
    .setPlaceholder('1d');
  input.setValue(formatDuration(currentSeconds).replace(/\s+/g, '') || '1d');
  modal.addComponents(actionRow(input));
  return modal;
}

/**
 * Reply to a modal submit: update the panel message when the modal came from
 * it, otherwise fall back to an ephemeral card so the response is never lost.
 */
async function safeModalResponse(interaction, cardOrCards) {
  // A modal opened from a panel message can edit that message; a modal with
  // no message behind it can only answer with an ephemeral card.
  const fromMessage = typeof interaction.isFromMessage === 'function' && interaction.isFromMessage();
  if (fromMessage) {
    const updated = await updateCard(interaction, cardOrCards);
    if (updated) return;
  }
  if (!interaction.replied && !interaction.deferred) {
    try {
      await interaction.reply(payloadFromCard(cardOrCards, { ephemeral: true }));
      return;
    } catch (error) {
      log.debug('Modal panel reply failed', error);
    }
  }
  await sendEphemeral(interaction, cardOrCards);
}

async function handlePanelModal(interaction, parts = {}) {
  // Modal ids are `traps:modal:<setting>`, so the router splits them into
  // action "modal" + rest ["<setting>"]. A plain string is accepted as well.
  let action;
  if (typeof parts === 'string') {
    action = parts;
  } else if (parts.action === 'modal') {
    action = Array.isArray(parts.rest) ? parts.rest[0] : parts.payload;
  } else {
    action = parts.action;
  }
  assertCanUsePanel(interaction);
  const guild = interaction.guild;
  if (!guild) return;

  if (action === 'roomname') {
    // Acknowledge the modal submit first: the rename below hits the Discord API.
    const acknowledged = await ackComponent(interaction);
    const raw = interaction.fields.getTextInputValue('roomname') || '';
    const name = normalizeTrapRoomName(raw || 'trap-room');
    setTrapSpamName(guild.id, name);
    const channelId = getTrapSpamChannelId(guild.id);
    let renamed = false;
    if (channelId) {
      let channel = guild.channels.cache.get(channelId);
      if (!channel) {
        try {
          channel = await guild.channels.fetch(channelId);
        } catch {
          channel = null;
        }
      }
      if (channel) {
        try {
          await channel.setName(name, 'DockeDock spam trap: room name changed by an administrator');
          renamed = true;
        } catch (error) {
          log.debug('Trap room rename failed', error);
        }
      }
    }
    const panel = renderTrapPanel(
      guild,
      renamed
        ? `> The trap room was renamed to \`${escapeText(name, 60)}\`.`
        : `> Trap room name saved as \`${escapeText(name, 60)}\`. It is applied when the trap room is created or next enabled.`,
    );
    await finishReply(interaction, panel, { acknowledged });
    return;
  }

  if (action === 'duration') {
    const acknowledged = await ackComponent(interaction);
    const raw = (interaction.fields.getTextInputValue('duration') || '').trim();
    const seconds = parseDuration(raw);
    if (seconds === null || seconds < 60 || seconds > HACKERS_MAX_BAN_SECONDS) {
      await finishReply(
        interaction,
        renderTrapPanel(guild, '> Enter a duration between **1 minute** and **7 days**, for example `30m`, `6h` or `1d`.'),
        { acknowledged },
      );
      return;
    }
    setHackersBanDurationSeconds(guild.id, seconds);
    await finishReply(
      interaction,
      renderTrapPanel(guild, `> Hackers trap temporary ban duration set to **${formatDuration(seconds)}**.`),
      { acknowledged },
    );
    return;
  }

  throw new UserError('Unknown trap setting.');
}

registerNamespace('traps', {
  button: (interaction, parts) => handlePanelButton(interaction, parts),
  select: (interaction, parts) => handlePanelSelect(interaction, parts),
  modal: (interaction, parts) => handlePanelModal(interaction, parts),
});

module.exports = {
  TRAP_TYPES,
  IMAGE_BURST_THRESHOLD,
  NSFW_URL_PATTERN,
  isEnabled,
  setEnabled,
  createSpamTrap,
  deleteSpamTrap,
  normalizeTrapRoomName,
  handleSpamTrapMessage,
  handleMrbestMessage,
  handleHackersMessage,
  handleTrapMessage,
  handleTrapRoomMessage,
  handleFlaggedSpammer,
  invalidateTrapConfig,
  detectHackersContent,
  countImages,
  isTempBanned,
  processExpiredTempBans,
  startTempBanWatcher,
  listGuildTempBans,
  trapStatus,
  renderTrapPanel,
  buildTrapWarningCard,
  refreshTrapRoomCard,
  banTrapMember,
  banOrFail,
  recordTrapAction,
  TRAP_ACTION_LABELS,
  _internal: {
    buildRoomNameModal,
    buildDurationModal,
    safeModalResponse,
    runPanelAction,
    handlePanelButton,
    handlePanelSelect,
    handlePanelModal,
    flaggedSpammers,
    imageBursts,
    lastMrbestAction,
    reset() {
      flaggedSpammers.clear();
      imageBursts.clear();
      lastMrbestAction.clear();
      trapKickMarks.clear();
      configCache.clear();
    },
  },
};
