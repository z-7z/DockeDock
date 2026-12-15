'use strict';

const { PermissionFlagsBits, MessageFlags } = require('discord.js');
const { extractUserTarget } = require('../../utils/parse');
const { UserError, friendlyDiscordError } = require('../../utils/errors');
const { card, payloadFromCard, escapeText, kvLines } = require('../../utils/ui');
const { resolveMember } = require('../../utils/discord');
const { logEvent, kvBlock, userLine, markOwnAction } = require('../../systems/modlog');
const { beginThinking } = require('../../systems/presence');

module.exports = {
  name: 'ban',
  category: 'Moderation',
  description: 'Ban a server member with an optional reason.',
  usage: '.ban @user [reason]',
  permissions: ['BanMembers'],
  botPermissions: ['BanMembers'],
  cooldown: 3,
  async execute(ctx) {
    const { message, guild, member, rawArgs } = ctx;
    const { id, reason } = extractUserTarget(rawArgs, guild);
    if (!id) {
      throw new UserError('Mention a member or provide their user ID.\n\n**Usage**\n`.ban @user [reason]`');
    }
    if (id === ctx.client.user.id) throw new UserError('I cannot ban myself.');
    if (id === guild.ownerId) throw new UserError('I cannot ban the server owner.');
    if (id === member.id) throw new UserError('You cannot ban yourself.');

    const target = await resolveMember(guild, id);
    if (!target) throw new UserError('That member could not be found in this server.');
    if (target.id === guild.ownerId) throw new UserError('I cannot ban the server owner.');
    if (target.id === ctx.client.user.id) throw new UserError('I cannot ban myself.');

    // Role hierarchy: invoker must be above the target.
    if (member.id !== guild.ownerId && member.roles.highest.comparePositionTo(target.roles.highest) <= 0) {
      throw new UserError('You cannot ban a member whose highest role is equal to or above your highest role.');
    }
    const me = guild.members.me;
    if (!me) throw new UserError('I could not verify my permissions in this server.');
    if (!me.permissions.has(PermissionFlagsBits.BanMembers)) {
      throw new UserError('I am missing the **Ban Members** permission.');
    }
    if (me.id !== guild.ownerId && me.roles.highest.comparePositionTo(target.roles.highest) <= 0) {
      throw new UserError('I cannot ban this member because their highest role is equal to or above my highest role.');
    }

    const cleanReason = reason ? escapeText(reason, 400) : 'No reason provided';
    const release = beginThinking('ban');
    try {
      // DM the target first when possible; DM failure never prevents the ban.
      let dmDelivered = false;
      try {
        const dm = card({
          type: 'warning',
          title: 'Docke Notification',
          body: [
            `You have been banned from **${escapeText(guild.name, 100)}**.`,
            `**Reason**\n${cleanReason}`,
            '**Appeal**\nContact the server staff if you believe this was a mistake.',
          ].join('\n\n'),
          timestamp: true,
        });
        await target.send(payloadFromCard(dm));
        dmDelivered = true;
      } catch {
        dmDelivered = false;
      }

      try {
        await guild.members.ban(target.id, { reason: `${reason || 'No reason provided'} | by ${member.user.username} (${member.id})` });
      } catch (error) {
        throw new UserError(`The ban did not complete: ${friendlyDiscordError(error)}`);
      }

      markOwnAction(guild.id, 'ban', target.id);

      await logEvent(guild, {
        type: 'error',
        title: 'Member Banned',
        blocks: [
          kvBlock([
            ['Target', userLine(target.user)],
            ['Moderator', userLine(member.user)],
            ['Reason', cleanReason],
            ['Notification', dmDelivered ? 'Delivered by direct message' : 'Direct message could not be delivered'],
          ]),
        ],
      });

      const result = card({
        type: 'success',
        title: 'Docke Finished',
        blocks: [
          kvLines([
            ['Member', `${escapeText(target.user.username, 64)} (${target.id})`],
            ['Reason', cleanReason],
            ['Notification', dmDelivered ? 'Target notified by direct message' : 'Target could not be notified'],
          ]),
        ],
        timestamp: true,
      });
      await ctx.reply(result);
    } finally {
      release();
    }
  },
};
