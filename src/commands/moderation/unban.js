'use strict';

const { PermissionFlagsBits } = require('discord.js');
const { extractUserTarget } = require('../../utils/parse');
const { UserError, friendlyDiscordError } = require('../../utils/errors');
const { card, escapeText, kvLines } = require('../../utils/ui');
const { logEvent, kvBlock, userLine } = require('../../systems/modlog');
const { beginThinking } = require('../../systems/presence');

module.exports = {
  name: 'unban',
  category: 'Moderation',
  description: 'Remove a ban by user ID so the person can rejoin.',
  usage: '.unban <user-id> [reason]',
  permissions: ['BanMembers'],
  botPermissions: ['BanMembers'],
  cooldown: 3,
  async execute(ctx) {
    const { guild, member, rawArgs } = ctx;
    const { id, reason } = extractUserTarget(rawArgs, guild);
    if (!id) {
      throw new UserError(
        'Provide the user ID of the banned account.\n\n**Usage**\n`.unban <user-id> [reason]`\nFind IDs in the server ban list or the moderation logs.',
      );
    }
    if (id === member.id) throw new UserError('You cannot unban yourself.');
    if (id === ctx.client.user.id) throw new UserError('I cannot unban myself.');

    const me = guild.members.me;
    if (!me || !me.permissions.has(PermissionFlagsBits.BanMembers)) {
      throw new UserError('I am missing the **Ban Members** permission.');
    }

    // Does the ban exist?
    let ban = null;
    try {
      ban = await guild.bans.fetch(id);
    } catch {
      ban = null;
    }
    if (!ban) {
      throw new UserError('That user is not banned in this server. Check the user ID and try again.');
    }

    const cleanReason = reason ? escapeText(reason, 400) : 'No reason provided';
    const release = beginThinking('unban');
    try {
      try {
        await guild.members.unban(id, `${reason || 'No reason provided'} | by ${member.user.username} (${member.id})`);
      } catch (error) {
        throw new UserError(`The unban did not complete: ${friendlyDiscordError(error)}`);
      }

      const targetUser = ban.user || { id, username: 'Unknown User' };
      await logEvent(guild, {
        type: 'info',
        title: 'Member Unbanned',
        blocks: [
          kvBlock([
            ['Target', userLine(targetUser)],
            ['Moderator', userLine(member.user)],
            ['Reason', cleanReason],
          ]),
        ],
      });

      await ctx.reply(
        card({
          type: 'success',
          title: 'Docke Finished',
          body: '> The ban was removed. The user can join again with a valid invite.',
          blocks: [
            kvLines([
              ['User', `${escapeText(targetUser.username || 'Unknown User', 64)} (${id})`],
              ['Reason', cleanReason],
            ]),
          ],
          timestamp: true,
        }),
      );
    } finally {
      release();
    }
  },
};
