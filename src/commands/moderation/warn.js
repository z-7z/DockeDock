'use strict';

const { extractUserTarget } = require('../../utils/parse');
const { UserError } = require('../../utils/errors');
const { card, payloadFromCard, escapeText, kvLines } = require('../../utils/ui');
const { resolveMember } = require('../../utils/discord');
const { logEvent, kvBlock, userLine } = require('../../systems/modlog');
const { addWarning } = require('../../utils/db');
const { isoDate } = require('../../utils/time');

module.exports = {
  name: 'warn',
  category: 'Moderation',
  description: 'Add a persistent warning record to a member.',
  usage: '.warn @user [reason]',
  permissions: ['ModerateMembers'],
  cooldown: 3,
  async execute(ctx) {
    const { guild, member, rawArgs } = ctx;
    const { id, reason } = extractUserTarget(rawArgs, guild);
    if (!id) {
      throw new UserError('Mention a member or provide their user ID.\n\n**Usage**\n`.warn @user [reason]`');
    }
    if (id === member.id) throw new UserError('You cannot warn yourself.');
    if (id === ctx.client.user.id) throw new UserError('I cannot warn myself.');

    const target = await resolveMember(guild, id);
    if (!target) throw new UserError('That member could not be found in this server.');
    if (target.id === guild.ownerId && member.id !== guild.ownerId) {
      throw new UserError('Only the server owner can warn themselves.');
    }
    if (member.id !== guild.ownerId && member.roles.highest.comparePositionTo(target.roles.highest) <= 0) {
      throw new UserError('You cannot warn a member whose highest role is equal to or above your highest role.');
    }

    const cleanReason = reason ? escapeText(reason, 400) : 'No reason provided';
    const record = addWarning(guild.id, target.id, member.id, reason ? String(reason).slice(0, 400) : 'No reason provided');

    let dmDelivered = false;
    try {
      const dm = card({
        type: 'warning',
        title: 'Docke Notification',
        body: [
          `You have received a warning in **${escapeText(guild.name, 100)}**.`,
          `**Warning ID**\n\`${record.id}\``,
          `**Reason**\n${cleanReason}`,
          `**Date**\n${isoDate(record.created_at)}`,
        ].join('\n\n'),
        timestamp: true,
      });
      await target.send(payloadFromCard(dm));
      dmDelivered = true;
    } catch {
      dmDelivered = false;
    }

    await logEvent(guild, {
      type: 'warning',
      title: 'Warned Member',
      blocks: [
        kvBlock([
          ['Target', userLine(target.user)],
          ['Moderator', userLine(member.user)],
          ['Warning ID', `\`${record.id}\``],
          ['Reason', cleanReason],
          ['Notification', dmDelivered ? 'Delivered by direct message' : 'Direct message could not be delivered'],
        ]),
      ],
    });

    await ctx.reply(
      card({
        type: 'success',
        title: 'Docke Warned Member',
        icon: 'warning',
        iconGuild: guild.id,
        blocks: [
          kvLines([
            ['Member', `${escapeText(target.user.username, 64)} (${target.id})`],
            ['Warning ID', `\`${record.id}\``],
            ['Reason', cleanReason],
            ['Notification', dmDelivered ? 'Member notified by direct message' : 'Member could not be notified'],
          ]),
        ],
        timestamp: true,
      }),
    );
  },
};
