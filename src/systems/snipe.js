'use strict';

/**
 * DockeDock `.snipe` (v1.9).
 *
 * Keeps a tiny in-memory buffer of the last deleted messages per channel so
 * staff can see what was removed right before someone complained.
 *
 *   - Only messages whose author is a human (not a bot, not a webhook) and
 *     that carry text are recorded.
 *   - Up to `MAX_PER_CHANNEL` (5) messages per channel, dropped after
 *     `BUFFER_TTL_MS` (10 minutes).
 *   - Nothing is written to SQLite: the buffer is a short-lived debugging aid.
 */

const { card, escapeText, kvLines } = require('../utils/ui');
const { relativeTimestamp } = require('../utils/time');

const MAX_PER_CHANNEL = 5;
const BUFFER_TTL_MS = 10 * 60 * 1000;

const buffers = new Map(); // channelId -> [{ id, authorId, authorName, content, createdAt, deletedAt }]

function prune(channelId, now = Date.now()) {
  const list = buffers.get(channelId);
  if (!list) return [];
  const fresh = list.filter(entry => now - entry.deletedAt <= BUFFER_TTL_MS);
  if (fresh.length) buffers.set(channelId, fresh);
  else buffers.delete(channelId);
  return fresh;
}

/**
 * Record a deleted message. Called from the `messageDelete` gateway event.
 * Silently ignores bots, webhooks, system messages and empty content.
 */
function recordDeletedMessage(message, now = Date.now()) {
  if (!message || !message.channelId) return false;
  const author = message.author || null;
  if (author?.bot || message.webhookId) return false;
  const content = typeof message.content === 'string' ? message.content.trim() : '';
  if (!content) return false;

  const list = prune(message.channelId, now);
  list.push({
    id: message.id || null,
    authorId: author?.id || null,
    authorName: author?.username || 'Unknown',
    content: content.slice(0, 500),
    createdAt: Number(message.createdTimestamp) || now,
    deletedAt: now,
  });
  while (list.length > MAX_PER_CHANNEL) list.shift();
  buffers.set(message.channelId, list);
  if (buffers.size > 3000) {
    for (const key of buffers.keys()) {
      prune(key, now);
      if (buffers.size <= 3000) break;
    }
  }
  return true;
}

/** Last `count` deleted messages of a channel, newest first. */
function listDeletedMessages(channelId, count = 1, now = Date.now()) {
  const list = prune(channelId, now);
  const limit = Math.max(1, Math.min(MAX_PER_CHANNEL, Number(count) || 1));
  return [...list].slice(-limit).reverse();
}

/** The `.snipe` card. */
function buildSnipeCard(guildId, channelId, entries, options = {}) {
  if (!entries.length) {
    return card({
      type: 'info',
      title: 'Docke Snipe',
      icon: 'trash',
      iconGuild: guildId,
      body: `> No deleted messages were recorded in <#${channelId}> in the last 10 minutes.`,
      timestamp: true,
    });
  }
  const blocks = entries.map((entry, index) => {
    const who = entry.authorId ? `<@${entry.authorId}> (${entry.authorId})` : 'Unknown';
    return `**${index + 1}. ${escapeText(entry.authorName, 64)}** — deleted ${relativeTimestamp(entry.deletedAt)}\n${kvLines([
      ['Author', who],
      ['Content', `\`\`\`\n${escapeText(entry.content, 400).replace(/```/g, "'''")}\n\`\`\``],
    ])}`;
  });
  return card({
    type: 'info',
    title: 'Docke Snipe',
    icon: 'trash',
    iconGuild: guildId,
    body: options.notice
      ? `> ${escapeText(options.notice, 200)}`
      : `> The last **${entries.length}** deleted message(s) in <#${channelId}>.`,
    blocks,
    timestamp: true,
  });
}

function resetSnipe() {
  buffers.clear();
}

module.exports = {
  MAX_PER_CHANNEL,
  BUFFER_TTL_MS,
  recordDeletedMessage,
  listDeletedMessages,
  buildSnipeCard,
  resetSnipe,
};
