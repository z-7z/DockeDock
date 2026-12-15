'use strict';

const { extractUserTarget } = require('../../utils/parse');
const { UserError, friendlyDiscordError } = require('../../utils/errors');
const { card, escapeText, kvLines, payloadFromCard } = require('../../utils/ui');
const { resolveUser } = require('../../utils/discord');
const { logEvent, kvBlock, userLine } = require('../../systems/modlog');

// Rate limiter: never repeatedly DM the same user automatically.
const recentCalls = new Map(); // `${guildId}:${userId}` -> timestamp
const CALL_COOLDOWN_MS = 60 * 1000;

module.exports = {
  name: 'call',
  category: 'Moderation',
  description: 'Send a private notification by direct message to a user.',
  usage: '.call @user [reason]',
  permissions: ['ModerateMembers'],
  cooldown: 3,
  async execute(ctx) {
    const { guild, member, rawArgs, client } = ctx;
    const { id, reason } = extractUserTarget(rawArgs, guild);
    if (!id) {
      throw new UserError('Mention a user or provide their user ID.\n\n**Usage**\n`.call @user [reason]`');
    }
    if (id === member.id) throw new UserError('You cannot call yourself.');
    if (id === client.user.id) throw new UserError('I cannot call myself.');

    const key = `${guild.id}:${id}`;
    const last = recentCalls.get(key) || 0;
    if (Date.now() - last < CALL_COOLDOWN_MS) {
      throw new UserError('This user was already contacted recently. Wait a minute before sending another notification.');
    }

    const user = await resolveUser(client, id);
    if (!user) throw new UserError('That user could not be found.');

    const cleanReason = reason ? escapeText(reason, 400) : 'No reason provided';
    const dm = card({
      type: 'info',
      title: 'Docke Notification',
      body: 'You have received a private notification from the server staff.',
      blocks: [`**Server**\n${escapeText(guild.name, 100)}\n\n**Reason**\n${cleanReason}`],
      timestamp: true,
    });

    let delivered = false;
    let failureText = null;
    try {
      await user.send(payloadFromCard(dm));
      delivered = true;
      recentCalls.set(key, Date.now());
      if (recentCalls.size > 1000) {
        const cutoff = Date.now() - CALL_COOLDOWN_MS;
        for (const [k, ts] of recentCalls) {
          if (ts < cutoff) recentCalls.delete(k);
        }
      }
    } catch (error) {
      failureText = friendlyDiscordError(error);
      if (error?.code === 50007) failureText = 'This user has direct messages closed.';
    }

    await logEvent(guild, {
      type: 'info',
      title: 'Sent Private Call',
      blocks: [
        kvBlock([
          ['Staff', userLine(member.user)],
          ['Recipient', userLine(user)],
          ['Reason', cleanReason],
          ['Delivery', delivered ? 'Delivered by direct message' : `Not delivered (${failureText || 'unknown reason'})`],
        ]),
      ],
    });

    if (!delivered) {
      await ctx.reply(
        card({
          type: 'warning',
          title: 'Docke Warning',
          body: `The notification could not be delivered.\n\n**Recipient**\n${escapeText(user.username, 64)} (${user.id})\n\n**Result**\n${escapeText(failureText || 'Direct messages are closed.', 200)}`,
          timestamp: true,
        }),
      );
      return;
    }

    await ctx.reply(
      card({
        type: 'success',
        title: 'Docke Sent Call',
        icon: 'megaphone',
        iconGuild: guild.id,
        body: 'The private notification was delivered successfully.',
        blocks: [
          kvLines([
            ['Recipient', `${escapeText(user.username, 64)} (${user.id})`],
            ['Delivery', 'Direct message delivered'],
          ]),
        ],
        timestamp: true,
      }),
    );
  },
};
