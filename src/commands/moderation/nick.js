'use strict';

const { PermissionFlagsBits } = require('discord.js');
const { extractUserTarget } = require('../../utils/parse');
const { UserError, friendlyDiscordError } = require('../../utils/errors');
const { card, escapeText, kvLines } = require('../../utils/ui');
const { resolveMember } = require('../../utils/discord');
const { logEvent, kvBlock, userLine } = require('../../systems/modlog');

module.exports = {
  name: 'nick',
  category: 'Moderation',
  description: 'Change or reset the server nickname of a member.',
  usage: '.nick @user [new nickname]',
  aliases: ['setnick', 'nickname'],
  permissions: ['ManageNicknames'],
  botPermissions: ['ManageNicknames'],
  cooldown: 3,
  async execute(ctx) {
    const { guild, member, rawArgs } = ctx;
    const { id, reason: newNickRaw } = extractUserTarget(rawArgs, guild);
    if (!id) {
      throw new UserError('Mention a member and the new nickname.\n\n**Usage**\n`.nick @user New Name`\n`.nick @user` (reset)');
    }
    const target = await resolveMember(guild, id);
    if (!target) throw new UserError('That member could not be found in this server.');
    if (target.id === guild.ownerId && member.id !== guild.ownerId) {
      throw new UserError('Only the server owner can change their own nickname.');
    }
    if (target.id !== member.id && member.id !== guild.ownerId && member.roles.highest.comparePositionTo(target.roles.highest) <= 0) {
      throw new UserError('You cannot change the nickname of a member whose highest role is equal to or above your highest role.');
    }
    const me = guild.members.me;
    if (!me || !me.permissions.has(PermissionFlagsBits.ManageNicknames)) {
      throw new UserError('I am missing the **Manage Nicknames** permission.');
    }
    if (target.id !== me.id && me.id !== guild.ownerId && me.roles.highest.comparePositionTo(target.roles.highest) <= 0) {
      throw new UserError('I cannot change this member nickname because their highest role is equal to or above my highest role.');
    }

    const requested = String(newNickRaw || '').trim();
    const newNick = requested ? requested.slice(0, 32) : null;
    const before = target.nickname || null;

    try {
      await target.setNickname(newNick, `Nickname changed by ${member.user.username} (${member.id})`);
    } catch (error) {
      throw new UserError(`The nickname could not be changed: ${friendlyDiscordError(error)}`);
    }

    await logEvent(guild, {
      type: 'info',
      title: 'Nickname Changed',
      blocks: [
        kvBlock([
          ['Target', userLine(target.user)],
          ['Moderator', userLine(member.user)],
          ['Before', before ? escapeText(before, 64) : 'No nickname'],
          ['After', newNick ? escapeText(newNick, 64) : 'Reset to username'],
        ]),
      ],
    });

    await ctx.reply(
      card({
        type: 'success',
        title: 'Docke Nickname Changed',
        icon: 'user',
        blocks: [
          kvLines([
            ['Member', `${escapeText(target.user.username, 64)} (${target.id})`],
            ['Previous Nickname', before ? escapeText(before, 64) : 'None'],
            ['New Nickname', newNick ? escapeText(newNick, 64) : 'Reset to username'],
          ]),
        ],
        timestamp: true,
      }),
    );
  },
};
