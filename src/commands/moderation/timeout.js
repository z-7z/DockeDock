'use strict';

const { PermissionFlagsBits } = require('discord.js');
const { extractUserTarget, parseTimeoutDuration, formatDuration } = require('../../utils/parse');
const { UserError, friendlyDiscordError } = require('../../utils/errors');
const { card, payloadFromCard, escapeText, kvLines } = require('../../utils/ui');
const { resolveMember } = require('../../utils/discord');
const { logEvent, kvBlock, userLine, markOwnAction } = require('../../systems/modlog');

module.exports = {
  name: 'timeout',
  category: 'Moderation',
  description: 'Apply a timeout to a member. Maximum duration is 28 days.',
  usage: '.timeout @user <duration> [reason]',
  permissions: ['ModerateMembers'],
  botPermissions: ['ModerateMembers'],
  cooldown: 3,
  async execute(ctx) {
    const { guild, member, rawArgs } = ctx;
    const { id, reason: rest } = extractUserTarget(rawArgs, guild);
    if (!id) {
      throw new UserError('Mention a member and provide a duration.\n\n**Usage**\n`.timeout @user <duration> [reason]`');
    }
    if (!rest) {
      throw new UserError('Provide a duration such as `10m`, `1h`, `2d` or `1h30m`.');
    }
    const durationToken = rest.split(/\s+/)[0];
    const reason = rest.slice(durationToken.length).trim();
    const parsed = parseTimeoutDuration(durationToken);
    if (!parsed.valid) {
      throw new UserError(`${parsed.error}\n\n**Usage**\n\`.timeout @user <duration> [reason]\``);
    }

    if (id === guild.ownerId) throw new UserError('I cannot time out the server owner.');
    if (id === ctx.client.user.id) throw new UserError('I cannot time out myself.');
    if (id === member.id) throw new UserError('You cannot time out yourself.');

    const target = await resolveMember(guild, id);
    if (!target) throw new UserError('That member could not be found in this server.');
    if (target.id === guild.ownerId) throw new UserError('I cannot time out the server owner.');
    if (target.permissions.has(PermissionFlagsBits.Administrator)) {
      throw new UserError('Discord does not allow timing out members with the Administrator permission.');
    }

    if (member.id !== guild.ownerId && member.roles.highest.comparePositionTo(target.roles.highest) <= 0) {
      throw new UserError('You cannot time out a member whose highest role is equal to or above your highest role.');
    }
    const me = guild.members.me;
    if (!me) throw new UserError('I could not verify my permissions in this server.');
    if (!me.permissions.has(PermissionFlagsBits.ModerateMembers)) {
      throw new UserError('I am missing the **Moderate Members** permission.');
    }
    if (me.id !== guild.ownerId && me.roles.highest.comparePositionTo(target.roles.highest) <= 0) {
      throw new UserError('I cannot time out this member because their highest role is equal to or above my highest role.');
    }

    const cleanReason = reason ? escapeText(reason, 400) : 'No reason provided';
    let dmDelivered = false;
    try {
      const dm = card({
        type: 'warning',
        title: 'Docke Notification',
        body: [
          `You have been timed out in **${escapeText(guild.name, 100)}**.`,
          `**Duration**\n${formatDuration(parsed.seconds)}`,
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
      await target.timeout(parsed.seconds * 1000, `${reason || 'No reason provided'} | by ${member.user.username} (${member.id})`);
    } catch (error) {
      throw new UserError(`The timeout did not apply: ${friendlyDiscordError(error)}`);
    }

    markOwnAction(guild.id, 'timeout', target.id);

    await logEvent(guild, {
      type: 'warning',
      title: 'Member Timed Out',
      blocks: [
        kvBlock([
          ['Target', userLine(target.user)],
          ['Moderator', userLine(member.user)],
          ['Duration', formatDuration(parsed.seconds)],
          ['Reason', cleanReason],
          ['Notification', dmDelivered ? 'Delivered by direct message' : 'Direct message could not be delivered'],
        ]),
      ],
    });

    await ctx.reply(
      card({
        type: 'success',
        title: 'Docke Member Timed Out',
        icon: 'mute',
        iconGuild: guild.id,
        blocks: [
          kvLines([
            ['Member', `${escapeText(target.user.username, 64)} (${target.id})`],
            ['Duration', formatDuration(parsed.seconds)],
            ['Until', `<t:${Math.floor((Date.now() + parsed.seconds * 1000) / 1000)}:f>`],
            ['Reason', cleanReason],
            ['Notification', dmDelivered ? 'Member notified by direct message' : 'Member could not be notified'],
          ]),
        ],
        timestamp: true,
      }),
    );
  },
};
