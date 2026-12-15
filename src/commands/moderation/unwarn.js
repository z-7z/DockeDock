'use strict';

const { extractUserTarget } = require('../../utils/parse');
const { UserError } = require('../../utils/errors');
const { card, kvLines } = require('../../utils/ui');
const { resolveMember } = require('../../utils/discord');
const { getWarning, removeWarning } = require('../../utils/db');
const { logEvent, kvBlock, userLine } = require('../../systems/modlog');

module.exports = {
  name: 'unwarn',
  category: 'Moderation',
  description: 'Remove one specific warning from a member.',
  usage: '.unwarn @user <warning-id>',
  permissions: ['ModerateMembers'],
  cooldown: 2,
  async execute(ctx) {
    const { guild, member, rawArgs } = ctx;
    const { id, reason: remainder } = extractUserTarget(rawArgs, guild);
    if (!id) {
      throw new UserError('Mention a member and provide a warning ID.\n\n**Usage**\n`.unwarn @user <warning-id>`');
    }
    const warningId = Number.parseInt(String(remainder || '').trim().replace(/^#/, ''), 10);
    if (!Number.isFinite(warningId) || warningId <= 0) {
      throw new UserError('Provide the numeric warning ID to remove.\n\n**Usage**\n`.unwarn @user <warning-id>`');
    }

    const target = await resolveMember(guild, id);
    if (!target) throw new UserError('That member could not be found in this server.');

    const record = getWarning(guild.id, target.id, warningId);
    if (!record) {
      throw new UserError(`Warning \`${warningId}\` was not found for this member.`);
    }

    const removed = removeWarning(guild.id, warningId);
    if (!removed) {
      throw new UserError('The warning could not be removed. It may have already been deleted by another moderator.');
    }

    await logEvent(guild, {
      type: 'info',
      title: 'Warning Removed',
      blocks: [
        kvBlock([
          ['Target', userLine(target.user)],
          ['Moderator', userLine(member.user)],
          ['Warning ID', `\`${warningId}\``],
          ['Original Reason', record.reason],
        ]),
      ],
    });

    await ctx.reply(
      card({
        type: 'success',
        title: 'Docke Warning Removed',
        icon: 'safe',
        blocks: [
          kvLines([
            ['Member', `${target.user.username} (${target.id})`],
            ['Removed Warning', `\`${warningId}\``],
            ['Original Reason', record.reason],
          ]),
        ],
        timestamp: true,
      }),
    );
  },
};
