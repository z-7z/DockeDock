'use strict';

/**
 * DockeDock welcome and leave messages (v1.9, extended in v2.0).
 *
 * `.welcome [#channel] <message>` (Manage Server) sets the channel and the
 * message posted when a human member joins. `.welcome off` disables it,
 * `.welcome status` shows the current configuration and `.welcome test` posts
 * a preview in the configured channel.
 *
 * Message placeholders: `{user}` (mention), `{name}` (username), `{server}`
 * (server name) and `{count}` (member count). A default message is used when
 * only a channel is set.
 *
 * v2.0:
 *   - The public welcome card no longer carries the "Use `.welcome status` to
 *     change this message." hint. The hint stays on the admin-only
 *     `.welcome status` card. Members should only ever see the welcome.
 *   - Leave messages: `.leave [#channel] <message>` / `.leave off` /
 *     `.leave status` / `.leave test`, with `{user}`, `{name}`, `{server}` and
 *     `{count}` placeholders (member count after leaving). Posted by the
 *     `guildMemberRemove` event.
 */

const { createLogger } = require('../utils/logger');
const { card, escapeText, kvLines, payloadFromCard } = require('../utils/ui');
const {
  getWelcomeChannelId,
  setWelcomeChannelId,
  getWelcomeMessage,
  setWelcomeMessage,
  getLeaveChannelId,
  setLeaveChannelId,
  getLeaveMessage,
  setLeaveMessage,
} = require('./settings');

const log = createLogger('Welcome');

const MAX_MESSAGE_LENGTH = 300;
const DEFAULT_WELCOME_MESSAGE = 'Welcome to **{server}**, {user}! You are member **#{count}**.';
const DEFAULT_LEAVE_MESSAGE = '**{name}** left **{server}**. We are now **{count}** members.';
const PLACEHOLDERS = ['{user}', '{name}', '{server}', '{count}'];

/** Replace the supported placeholders in a welcome/leave message. */
function renderWelcomeText(template, context = {}) {
  const text = String(template || DEFAULT_WELCOME_MESSAGE);
  return text
    .replace(/\{user\}/gi, context.userMention || 'the new member')
    .replace(/\{name\}/gi, context.username ? escapeText(context.username, 64) : 'new member')
    .replace(/\{server\}/gi, escapeText(context.serverName || 'this server', 100))
    .replace(/\{count\}/gi, String(context.memberCount ?? '?'));
}

/**
 * The public welcome card posted in the configured channel.
 * v2.0: the card shows ONLY the welcome text — no "how to change" hint.
 */
function buildWelcomeCard({ guildId, template, context, avatarUrl = null }) {
  return card({
    type: 'success',
    title: 'Docke Welcome',
    icon: 'fun',
    iconGuild: guildId,
    body: `> ${renderWelcomeText(template, context)}`,
    thumbnail: avatarUrl ? { url: avatarUrl } : undefined,
    timestamp: true,
  });
}

/** The public leave card posted in the leave channel. */
function buildLeaveCard({ guildId, template, context }) {
  return card({
    type: 'neutral',
    title: 'Docke Goodbye',
    icon: 'user',
    iconGuild: guildId,
    body: `> ${renderWelcomeText(template || DEFAULT_LEAVE_MESSAGE, context)}`,
    timestamp: true,
  });
}

/** True when the bot can post in the channel (best effort, defaults to true). */
function canPostIn(channel, guild) {
  const me = guild?.members?.me;
  if (!me || typeof channel?.permissionsFor !== 'function') return true;
  try {
    const perms = channel.permissionsFor(me);
    if (perms && typeof perms.has === 'function') return perms.has(['ViewChannel', 'SendMessages']);
  } catch {
    // fall through
  }
  return true;
}

/** Resolve a guild channel id (cache first, then fetch). */
async function resolveGuildChannel(guild, channelId) {
  if (!guild || !channelId) return null;
  let channel = guild.channels?.cache?.get?.(channelId) || null;
  if (!channel && typeof guild.channels?.fetch === 'function') {
    channel = await guild.channels.fetch(channelId).catch(() => null);
  }
  return channel;
}

/**
 * Post the welcome message for a joining member. Best effort; never throws.
 */
async function sendWelcomeMessage(member) {
  try {
    const guild = member?.guild;
    if (!guild || !member.user || member.user.bot) return false;
    const channelId = getWelcomeChannelId(guild.id);
    if (!channelId) return false;
    const channel = await resolveGuildChannel(guild, channelId);
    if (!channel || typeof channel.send !== 'function') return false;
    if (!canPostIn(channel, guild)) return false;
    const template = getWelcomeMessage(guild.id) || DEFAULT_WELCOME_MESSAGE;
    const context = {
      userMention: `<@${member.id}>`,
      username: member.user.username,
      serverName: guild.name,
      memberCount: guild.memberCount,
    };
    const avatarUrl = typeof member.user.displayAvatarURL === 'function'
      ? member.user.displayAvatarURL({ extension: 'png', size: 256 })
      : null;
    const payload = payloadFromCard(buildWelcomeCard({ guildId: guild.id, template, context, avatarUrl }));
    // Welcome the new member with a real ping of that single member only.
    payload.allowedMentions = { parse: [], users: [member.id], roles: [], repliedUser: false };
    await channel.send(payload);
    return true;
  } catch (error) {
    log.debug('Welcome message could not be sent', error);
    return false;
  }
}

/**
 * Post the leave message when a (non-bot) member leaves. Best effort; never
 * throws. The member is NOT pinged on leave (they already left); the count is
 * the member count after the departure.
 */
async function sendLeaveMessage(member) {
  try {
    const guild = member?.guild;
    if (!guild || !member.user || member.user.bot) return false;
    const channelId = getLeaveChannelId(guild.id);
    if (!channelId) return false;
    const channel = await resolveGuildChannel(guild, channelId);
    if (!channel || typeof channel.send !== 'function') return false;
    if (!canPostIn(channel, guild)) return false;
    const template = getLeaveMessage(guild.id) || DEFAULT_LEAVE_MESSAGE;
    const context = {
      userMention: escapeText(member.user.username || 'A member', 64),
      username: member.user.username,
      serverName: guild.name,
      memberCount: guild.memberCount,
    };
    await channel.send(payloadFromCard(buildLeaveCard({ guildId: guild.id, template, context })));
    return true;
  } catch (error) {
    log.debug('Leave message could not be sent', error);
    return false;
  }
}

/** `.welcome` status card (admin-only, hint lives here). */
function buildWelcomeStatusCard(guild) {
  const channelId = getWelcomeChannelId(guild?.id);
  const message = getWelcomeMessage(guild?.id) || DEFAULT_WELCOME_MESSAGE;
  const leaveChannelId = getLeaveChannelId(guild?.id);
  const leaveMessage = getLeaveMessage(guild?.id) || DEFAULT_LEAVE_MESSAGE;
  return card({
    type: 'info',
    title: 'Docke Welcome',
    icon: 'megaphone',
    iconGuild: guild?.id,
    body: '> Welcome and leave messages are posted when a member joins or leaves.',
    blocks: [
      kvLines([
        ['Welcome Channel', channelId ? `<#${channelId}>` : 'Not configured'],
        ['Welcome Message', escapeText(message, MAX_MESSAGE_LENGTH)],
        ['Leave Channel', leaveChannelId ? `<#${leaveChannelId}>` : 'Not configured'],
        ['Leave Message', escapeText(leaveMessage, MAX_MESSAGE_LENGTH)],
        ['Placeholders', PLACEHOLDERS.map(token => `\`${token}\``).join(' • ')],
      ]),
      '-# `.welcome #channel <message>` sets the welcome • `.leave #channel <message>` sets the leave message • `.welcome test` / `.leave test` send a preview • `.welcome off` / `.leave off` disable them.',
    ],
    timestamp: true,
  });
}

module.exports = {
  MAX_MESSAGE_LENGTH,
  DEFAULT_WELCOME_MESSAGE,
  DEFAULT_LEAVE_MESSAGE,
  PLACEHOLDERS,
  renderWelcomeText,
  buildWelcomeCard,
  buildLeaveCard,
  buildWelcomeStatusCard,
  sendWelcomeMessage,
  sendLeaveMessage,
};
