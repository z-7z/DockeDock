'use strict';

/**
 * DockeDock welcome messages (v1.9).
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
 * The welcome message is posted as a normal Components V2 card by
 * `sendWelcomeMessage(member)`, called from the `guildMemberAdd` event.
 */

const { createLogger } = require('../utils/logger');
const { card, escapeText, kvLines, payloadFromCard } = require('../utils/ui');
const {
  getWelcomeChannelId,
  setWelcomeChannelId,
  getWelcomeMessage,
  setWelcomeMessage,
} = require('./settings');

const log = createLogger('Welcome');

const MAX_MESSAGE_LENGTH = 300;
const DEFAULT_WELCOME_MESSAGE = 'Welcome to **{server}**, {user}! You are member **#{count}**.';
const PLACEHOLDERS = ['{user}', '{name}', '{server}', '{count}'];

/** Replace the supported placeholders in a welcome message. */
function renderWelcomeText(template, context = {}) {
  const text = String(template || DEFAULT_WELCOME_MESSAGE);
  return text
    .replace(/\{user\}/gi, context.userMention || 'the new member')
    .replace(/\{name\}/gi, context.username ? escapeText(context.username, 64) : 'new member')
    .replace(/\{server\}/gi, escapeText(context.serverName || 'this server', 100))
    .replace(/\{count\}/gi, String(context.memberCount ?? '?'));
}

/** The welcome card posted in the configured channel. */
function buildWelcomeCard({ guildId, template, context, notice }) {
  return card({
    type: notice ? 'info' : 'success',
    title: 'Docke Welcome',
    icon: 'fun',
    iconGuild: guildId,
    body: notice ? `> ${notice}` : `> ${renderWelcomeText(template, context)}`,
    blocks: notice ? [`> ${renderWelcomeText(template, context)}`] : ['-# Use `.welcome status` to change this message.'],
    timestamp: true,
  });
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
    let channel = guild.channels?.cache?.get?.(channelId) || null;
    if (!channel && typeof guild.channels?.fetch === 'function') {
      channel = await guild.channels.fetch(channelId).catch(() => null);
    }
    if (!channel || typeof channel.send !== 'function') return false;
    const me = guild.members?.me;
    if (me && typeof channel.permissionsFor === 'function') {
      const perms = channel.permissionsFor(me);
      if (perms?.has && !perms.has(['ViewChannel', 'SendMessages'])) return false;
    }
    const template = getWelcomeMessage(guild.id) || DEFAULT_WELCOME_MESSAGE;
    const context = {
      userMention: `<@${member.id}>`,
      username: member.user.username,
      serverName: guild.name,
      memberCount: guild.memberCount,
    };
    const built = buildWelcomeCard({ guildId: guild.id, template, context });
    const payload = payloadFromCard(built);
    // Welcome the new member with a real ping of that single member only.
    payload.allowedMentions = { parse: [], users: [member.id], roles: [], repliedUser: false };
    await channel.send(payload);
    return true;
  } catch (error) {
    log.debug('Welcome message could not be sent', error);
    return false;
  }
}

/** `.welcome` status card. */
function buildWelcomeStatusCard(guild) {
  const channelId = getWelcomeChannelId(guild?.id);
  const message = getWelcomeMessage(guild?.id) || DEFAULT_WELCOME_MESSAGE;
  return card({
    type: 'info',
    title: 'Docke Welcome',
    icon: 'megaphone',
    iconGuild: guild?.id,
    body: '> Welcome messages are posted when a new member joins.',
    blocks: [
      kvLines([
        ['Welcome Channel', channelId ? `<#${channelId}>` : 'Not configured'],
        ['Message', escapeText(message, MAX_MESSAGE_LENGTH)],
        ['Placeholders', PLACEHOLDERS.map(token => `\`${token}\``).join(' • ')],
      ]),
      '-# `.welcome #channel <message>` sets it • `.welcome test` sends a preview • `.welcome off` disables it.',
    ],
    timestamp: true,
  });
}

module.exports = {
  MAX_MESSAGE_LENGTH,
  DEFAULT_WELCOME_MESSAGE,
  PLACEHOLDERS,
  renderWelcomeText,
  buildWelcomeCard,
  buildWelcomeStatusCard,
  sendWelcomeMessage,
};
