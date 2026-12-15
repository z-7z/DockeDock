'use strict';

const { PermissionFlagsBits } = require('discord.js');
const { extractUserTarget } = require('../../utils/parse');
const { UserError, friendlyDiscordError } = require('../../utils/errors');
const { card, payloadFromCard, escapeText, kvLines } = require('../../utils/ui');
const { resolveMember } = require('../../utils/discord');
const { logEvent, kvBlock, userLine, markOwnAction } = require('../../systems/modlog');
const { beginThinking } = require('../../systems/presence');

module.exports = {
  name: 'softban',
  category: 'Moderation',
  description: 'Ban and immediately unban a member to delete their recent messages.',
  usage: '.softban @user [reason]',
  aliases: ['softbanish'],
  permissions: ['BanMembers'],
  botPermissions: ['BanMembers'],
  cooldown: 4,
  async execute(ctx) {
    const { guild, member, rawArgs } = ctx;
    const { id, reason } = extractUserTarget(rawArgs, guild);
    if (!id) {
      throw new UserError('Mention a member or provide their user ID.\n\n**Usage**\n`.softban @user [reason]`');
    }
    if (id === ctx.client.user.id) throw new UserError('I cannot softban myself.');
    if (id === guild.ownerId) throw new UserError('I cannot softban the server owner.');
    if (id === member.id) throw new UserError('You cannot softban yourself.');

    const target = await resolveMember(guild, id);
    if (!target) throw new UserError('That member could not be found in this server.');
    if (target.id === guild.ownerId) throw new UserError('I cannot softban the server owner.');

    if (member.id !== guild.ownerId && member.roles.highest.comparePositionTo(target.roles.highest) <= 0) {
      throw new UserError('You cannot softban a member whose highest role is equal to or above your highest role.');
    }
    const me = guild.members.me;
    if (!me) throw new UserError('I could not verify my permissions in this server.');
    if (!me.permissions.has(PermissionFlagsBits.BanMembers)) {
      throw new UserError('I am missing the **Ban Members** permission.');
    }
    if (me.id !== guild.ownerId && me.roles.highest.comparePositionTo(target.roles.highest) <= 0) {
      throw new UserError('I cannot softban this member because their highest role is equal to or above my highest role.');
    }

    const cleanReason = reason ? escapeText(reason, 400) : 'No reason provided';
    const auditReason = `${reason || 'No reason provided'} | softban by ${member.user.username} (${member.id})`;
    const release = beginThinking('softban');
    try {
      // Direct message the target first when possible; a failed DM never blocks the action.
      let dmDelivered = false;
      try {
        const dm = card({
          type: 'warning',
          title: 'Docke Notification',
          body: [
            `You were removed from **${escapeText(guild.name, 100)}** and may rejoin with a new invite.`,
            `**Reason**\n${cleanReason}`,
          ].join('\n\n'),
          timestamp: true,
        });
        await target.send(payloadFromCard(dm));
        dmDelivered = true;
      } catch {
        dmDelivered = false;
      }

      markOwnAction(guild.id, 'ban', target.id);
      try {
        await guild.members.ban(target.id, { reason: auditReason, deleteMessageSeconds: 86400 });
      } catch (error) {
        throw new UserError(`The softban did not complete: ${friendlyDiscordError(error)}`);
      }
      try {
        await guild.members.unban(target.id, `${auditReason} | softban release`);
      } catch (error) {
        throw new UserError(
          `The member was banned, but the automatic unban failed: ${friendlyDiscordError(error)}\n\nUse \`.unban ${target.id}\` to finish the softban.`,
        );
      }

      await logEvent(guild, {
        type: 'warning',
        title: 'Member Softbanned',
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
              ['Messages', 'Recent messages from the last 24 hours were removed'],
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
