'use strict';

const { extractUserTarget } = require('../../utils/parse');
const { UserError } = require('../../utils/errors');
const { card, escapeText, kvLines } = require('../../utils/ui');
const { resolveMember } = require('../../utils/discord');
const { getWarnings, clearWarnings } = require('../../utils/db');
const { logEvent, kvBlock, userLine } = require('../../systems/modlog');

module.exports = {
  name: 'clearwarns',
  category: 'Moderation',
  description: 'Remove every warning from a member.',
  usage: '.clearwarns @user',
  aliases: ['delwarns', 'resetwarns'],
  permissions: ['ModerateMembers'],
  cooldown: 3,
  async execute(ctx) {
    const { guild, member, rawArgs } = ctx;
    const { id } = extractUserTarget(rawArgs, guild);
    if (!id) {
      throw new UserError('Mention a member whose warnings should be cleared.\n\n**Usage**\n`.clearwarns @user`');
    }
    const target = await resolveMember(guild, id);
    if (!target) throw new UserError('That member could not be found in this server.');
    if (member.id !== guild.ownerId && member.roles.highest.comparePositionTo(target.roles.highest) <= 0) {
      throw new UserError('You cannot clear warnings of a member whose highest role is equal to or above your highest role.');
    }

    const existing = getWarnings(guild.id, target.id);
    if (!existing.length) {
      await ctx.reply(
        card({
          type: 'info',
          title: 'Docke Info',
          body: `**${escapeText(target.user.username, 64)}** has no warnings to clear.`,
          timestamp: true,
        }),
      );
      return;
    }

    const removed = clearWarnings(guild.id, target.id);

    await logEvent(guild, {
      type: 'info',
      title: 'Cleared Warnings',
      blocks: [
        kvBlock([
          ['Target', userLine(target.user)],
          ['Moderator', userLine(member.user)],
          ['Removed Warnings', `${removed}`],
        ]),
      ],
    });

    await ctx.reply(
      card({
        type: 'success',
        title: 'Docke Cleared Warnings',
        icon: 'safe',
        blocks: [
          kvLines([
            ['Member', `${escapeText(target.user.username, 64)} (${target.id})`],
            ['Warnings Removed', `${removed}`],
          ]),
        ],
        timestamp: true,
      }),
    );
  },
};
