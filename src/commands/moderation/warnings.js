'use strict';

const { extractUserTarget } = require('../../utils/parse');
const { UserError } = require('../../utils/errors');
const { card, escapeText, bulletList } = require('../../utils/ui');
const { resolveMember } = require('../../utils/discord');
const { getWarnings } = require('../../utils/db');
const { isoDate } = require('../../utils/time');

module.exports = {
  name: 'warnings',
  category: 'Moderation',
  description: 'Display the warning history of a member.',
  usage: '.warnings @user',
  permissions: ['ModerateMembers'],
  cooldown: 2,
  async execute(ctx) {
    const { guild, rawArgs } = ctx;
    const { id } = extractUserTarget(rawArgs, guild);
    if (!id) {
      throw new UserError('Mention a member or provide their user ID.\n\n**Usage**\n`.warnings @user`');
    }
    const target = await resolveMember(guild, id);
    if (!target) throw new UserError('That member could not be found in this server.');

    const warnings = getWarnings(guild.id, target.id);
    if (!warnings.length) {
      await ctx.reply(
        card({
          type: 'info',
          title: 'Docke Info',
          body: `**${escapeText(target.user.username, 64)}** has no warnings in this server.`,
          timestamp: true,
        }),
      );
      return;
    }

    const lines = warnings.map(record => {
      const moderator = guild.members.cache.get(record.moderator_id);
      const moderatorText = moderator ? `@${moderator.user.username}` : `<@${record.moderator_id}>`;
      return `- **#${record.id}** — ${escapeText(record.reason, 150)}\n  - Moderator: ${escapeText(moderatorText, 70)}\n  - Date: ${isoDate(record.created_at)}`;
    });

    const body = bulletList(lines, { maxChars: 2000 });
    await ctx.reply(
      card({
        type: 'info',
        title: 'Docke Warnings',
        body: `**Member**\n${escapeText(target.user.username, 64)} (${target.id})\n\n**Total Warnings**\n${warnings.length}`,
        blocks: [body],
        timestamp: true,
      }),
    );
  },
};
