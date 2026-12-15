'use strict';

const { PermissionFlagsBits } = require('discord.js');
const { extractUserTarget } = require('../../utils/parse');
const { UserError, friendlyDiscordError } = require('../../utils/errors');
const { card, payloadFromCard, escapeText, kvLines } = require('../../utils/ui');
const { resolveMember } = require('../../utils/discord');
const { logEvent, kvBlock, userLine, markOwnAction } = require('../../systems/modlog');
const { beginThinking } = require('../../systems/presence');

module.exports = {
  name: 'kick',
  category: 'Moderation',
  description: 'Kick a member from the server with a reason.',
  usage: '.kick @user [reason]',
  permissions: ['KickMembers'],
  botPermissions: ['KickMembers'],
  cooldown: 3,
  async execute(ctx) {
    const { guild, member, rawArgs } = ctx;
    const { id, reason } = extractUserTarget(rawArgs, guild);
    if (!id) {
      throw new UserError('Mention a member or provide their user ID.\n\n**Usage**\n`.kick @user [reason]`');
    }
    if (id === ctx.client.user.id) throw new UserError('I cannot kick myself.');
    if (id === guild.ownerId) throw new UserError('I cannot kick the server owner.');
    if (id === member.id) throw new UserError('You cannot kick yourself.');

    const target = await resolveMember(guild, id);
    if (!target) throw new UserError('That member could not be found in this server.');

    if (member.id !== guild.ownerId && member.roles.highest.comparePositionTo(target.roles.highest) <= 0) {
      throw new UserError('You cannot kick a member whose highest role is equal to or above your highest role.');
    }
    const me = guild.members.me;
    if (!me) throw new UserError('I could not verify my permissions in this server.');
    if (!me.permissions.has(PermissionFlagsBits.KickMembers)) {
      throw new UserError('I am missing the **Kick Members** permission.');
    }
    if (me.id !== guild.ownerId && me.roles.highest.comparePositionTo(target.roles.highest) <= 0) {
      throw new UserError('I cannot kick this member because their highest role is equal to or above my highest role.');
    }

    const cleanReason = reason ? escapeText(reason, 400) : 'No reason provided';
    const release = beginThinking('kick');
    try {
      let dmDelivered = false;
      try {
        const dm = card({
          type: 'warning',
          title: 'Docke Notification',
          body: [
            `You have been kicked from **${escapeText(guild.name, 100)}**.`,
            `**Reason**\n${cleanReason}`,
          ].join('\n\n'),
          timestamp: true,
        });
        await target.send(payloadFromCard(dm));
        dmDelivered = true;
      } catch {
        dmDelivered = false;
      }

      try {
        await target.kick(`${reason || 'No reason provided'} | by ${member.user.username} (${member.id})`);
      } catch (error) {
        throw new UserError(`The kick did not complete: ${friendlyDiscordError(error)}`);
      }

      markOwnAction(guild.id, 'kick', target.id);

      await logEvent(guild, {
        type: 'warning',
        title: 'Member Kicked',
        blocks: [
          kvBlock([
            ['Target', userLine(target.user)],
            ['Moderator', userLine(member.user)],
            ['Reason', cleanReason],
            ['Notification', dmDelivered ? 'Delivered by direct message' : 'Direct message could not be delivered'],
          ]),
        ],
      });

      await ctx.reply(
        card({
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
        }),
      );
    } finally {
      release();
    }
  },
};
