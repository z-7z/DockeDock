'use strict';

const { PermissionFlagsBits } = require('discord.js');
const { createLogger } = require('../utils/logger');
const { handleMessage } = require('../systems/commands');
const { isAutomodeEnabled } = require('../systems/settings');
const { extractInviteCandidates, validateCandidates } = require('../utils/invites');
const { isTrustedInvite } = require('../utils/db');
const { logEvent, kvBlock, userLine } = require('../systems/modlog');
const { card, payloadFromCard, escapeText } = require('../utils/ui');
const { hasPermission } = require('../utils/discord');
const { moderateMessage } = require('../systems/nsfw');
const { handleTrapMessage, handleTrapRoomMessage } = require('../systems/traps');
const { recordMessage: recordTicketActivity } = require('../systems/tickets');

const log = createLogger('MessageCreate');
const warnedAuthors = new Map(); // `${guildId}:${userId}` -> timestamp

function shouldNotifyAuthor(guildId, userId) {
  const key = `${guildId}:${userId}`;
  const now = Date.now();
  const last = warnedAuthors.get(key) || 0;
  if (now - last < 10 * 60 * 1000) return false;
  warnedAuthors.set(key, now);
  if (warnedAuthors.size > 2000) {
    for (const [k, ts] of warnedAuthors) {
      if (now - ts > 10 * 60 * 1000) warnedAuthors.delete(k);
    }
  }
  return true;
}

async function notifyInviteAuthor(message, matched) {
  try {
    const built = card({
      type: 'warning',
      title: 'Docke Notification',
      body: [
        `Your message in **${escapeText(message.guild.name, 100)}** was removed because it contained a Discord server invite.`,
        `**Channel**\n<#${message.channelId}>`,
        matched?.guildName ? `**Invite Server**\n${escapeText(matched.guildName, 100)}` : '',
        'Discord server invite links are not allowed in this server.',
      ]
        .filter(Boolean)
        .join('\n\n'),
      timestamp: true,
    });
    await message.author.send(payloadFromCard(built));
  } catch {
    // DMs closed: not an error.
  }
}

/**
 * Smart invite protection: only deletes messages containing confirmed Discord
 * server invites that are not on the trusted list.
 */
async function handleAutomode(message, client) {
  const guild = message.guild;
  const candidates = extractInviteCandidates(message.content);
  if (!candidates.length) return false;

  // Leave staff/administrators alone so they can post invites when needed.
  if (message.member && (hasPermission(message.member, PermissionFlagsBits.Administrator) || hasPermission(message.member, PermissionFlagsBits.ManageMessages))) {
    return false;
  }

  const { confirmed, inconclusive } = await validateCandidates(client, candidates);
  if (inconclusive.length) {
    log.debug('Invite validation was inconclusive; leaving message untouched', {
      guildId: guild.id,
      messageId: message.id,
      count: inconclusive.length,
    });
  }
  if (!confirmed.length) return false;

  // Filter out trusted invite codes (both raw code and resolved code).
  const untrusted = confirmed.filter(entry => {
    const rawCode = entry.candidate.code;
    const resolvedCode = String(entry.result.code || '').toLowerCase();
    return !isTrustedInvite(guild.id, rawCode) && !isTrustedInvite(guild.id, resolvedCode);
  });
  if (!untrusted.length) return false;

  let deleted = false;
  try {
    await message.delete();
    deleted = true;
  } catch (error) {
    log.warn('Could not delete invite message; missing Manage Messages?', error);
  }

  const first = untrusted[0].result;
  const codes = untrusted.map(entry => entry.result.code || entry.candidate.code);
  await logEvent(guild, {
    type: 'info',
    title: 'Blocked Invite',
    blocks: [
      kvBlock([
        ['Author', userLine(message.author)],
        ['Channel', `<#${message.channelId}>`],
        ['Invite Codes', codes.map(code => `\`${escapeText(code, 40)}\``).join(', ')],
        ['Invite Server', escapeText(first.guildName || 'Unknown', 100)],
        ['Message Deleted', deleted ? 'Yes' : 'No (missing permissions)'],
        ['Message Content', `\`\`\`\n${escapeText(String(message.content || '').slice(0, 500), 500)}\n\`\`\``],
      ]),
    ],
    dedupeKey: `invite:${message.id}`,
  });

  if (deleted && shouldNotifyAuthor(guild.id, message.author.id)) {
    await notifyInviteAuthor(message, first);
  }
  return deleted;
}

module.exports = {
  name: 'messageCreate',
  once: false,
  async execute(message, maybeClient) {
    try {
      // discord.js v14 passes only the message to messageCreate listeners; the
      // second argument is not provided. Always use message.client.
      const client = maybeClient || message?.client || null;
      if (!message.guild || message.author?.bot || message.webhookId) return;
      if (message.system) return;
      await recordTicketActivity(message);

      // 1. The spam trap room: EVERY message written there (even one that looks
      //    like a command) is removed and its writer is banned (temporary ban;
      //    if the ban is not possible the messages are deleted and a
      //    "Docke Failed" notice is posted instead).
      if (await handleTrapRoomMessage(message)) return;

      // 2. Prefix commands.
      const handled = await handleMessage(message, client);
      if (handled) return;

      // 3. Protection traps (flagged spammers, mrbest image trap, hackers trap).
      //    They run before automode so a trap message always triggers first.
      const trapped = await handleTrapMessage(message);
      if (trapped === 'spam' || trapped === 'mrbest' || trapped === 'hackers') return;

      // 3. Smart invite protection.
      if (isAutomodeEnabled(message.guild.id) && message.content) {
        const deleted = await handleAutomode(message, client);
        if (deleted) return;
      }

      // 4. Optional image moderation (does nothing without Sightengine credentials).
      await moderateMessage(message);
    } catch (error) {
      log.error('messageCreate handler failed', error);
    }
  },
};
