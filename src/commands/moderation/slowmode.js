'use strict';

const { PermissionFlagsBits, ChannelType } = require('discord.js');
const { parseDuration, formatDuration } = require('../../utils/parse');
const { UserError, friendlyDiscordError } = require('../../utils/errors');
const { card, kvLines } = require('../../utils/ui');
const { extractChannelTarget } = require('../../utils/parse');
const { resolveChannel } = require('../../utils/discord');
const { logEvent, kvBlock, userLine } = require('../../systems/modlog');

const MAX_SLOWMODE_SECONDS = 6 * 60 * 60; // Discord limit: 6 hours

const SLOWMODE_CHANNEL_TYPES = [
  ChannelType.GuildText,
  ChannelType.GuildAnnouncement,
  ChannelType.GuildForum,
  ChannelType.GuildMedia,
];

function describeSlowmode(seconds) {
  if (!seconds) return 'Off';
  return `${formatDuration(seconds)} (${seconds}s)`;
}

module.exports = {
  name: 'slowmode',
  category: 'Moderation',
  description: 'Set or disable slowmode in a text channel.',
  usage: '.slowmode [channel] <duration|off>',
  aliases: ['slow'],
  permissions: ['ManageChannels'],
  botPermissions: ['ManageChannels'],
  cooldown: 3,
  async execute(ctx) {
    const { guild, member, rawArgs, channel } = ctx;
    const trimmed = String(rawArgs || '').trim();
    if (!trimmed) {
      const current = channel?.rateLimitPerUser || 0;
      await ctx.reply(
        card({
          type: 'info',
          title: 'Docke Slowmode',
          icon: 'clock',
          iconGuild: guild.id,
          body: kvLines([
            ['Channel', channel?.id ? `<#${channel.id}>` : 'Current channel'],
            ['Current Slowmode', describeSlowmode(current)],
            ['Usage', '`.slowmode 10s`\n`.slowmode #channel 1m`\n`.slowmode off`'],
          ]),
          timestamp: true,
        }),
      );
      return;
    }

    // Optional leading channel mention/ID, then the value.
    let targetChannel = channel;
    let valueToken = trimmed;
    const { id: channelId, rest } = extractChannelTarget(trimmed);
    if (channelId && rest) {
      const resolved = await resolveChannel(guild, channelId);
      if (!resolved) throw new UserError('That channel could not be found in this server.');
      targetChannel = resolved;
      valueToken = rest;
    } else if (channelId && !rest) {
      // Only a channel was given: report its slowmode instead of guessing.
      const resolved = await resolveChannel(guild, channelId);
      if (!resolved) throw new UserError('That channel could not be found in this server.');
      await ctx.reply(
        card({
          type: 'info',
          title: 'Docke Slowmode',
          icon: 'clock',
          iconGuild: guild.id,
          body: kvLines([
            ['Channel', `<#${resolved.id}>`],
            ['Current Slowmode', describeSlowmode(resolved.rateLimitPerUser || 0)],
            ['Usage', '`.slowmode #channel <duration|off>`'],
          ]),
          timestamp: true,
        }),
      );
      return;
    }

    if (!targetChannel || !SLOWMODE_CHANNEL_TYPES.includes(targetChannel.type)) {
      throw new UserError('Slowmode can only be set in text, announcement, forum or media channels.');
    }

    const me = guild.members.me;
    const perms = targetChannel.permissionsFor?.(me);
    if (!perms || !perms.has(PermissionFlagsBits.ManageChannels)) {
      throw new UserError('I need the **Manage Channels** permission in that channel.');
    }

    let seconds;
    const token = valueToken.trim().toLowerCase();
    if (['off', '0', 'none', 'disable', 'disabled', 'clear'].includes(token)) {
      seconds = 0;
    } else {
      const parsed = parseDuration(token);
      if (parsed === null) {
        throw new UserError('Invalid duration. Use forms like `5s`, `10s`, `1m`, `1h30m` or `off`.\n\n**Usage**\n`.slowmode [channel] <duration|off>`');
      }
      if (parsed > MAX_SLOWMODE_SECONDS) {
        throw new UserError('Discord allows slowmode up to **6 hours**. Choose a shorter duration.');
      }
      seconds = parsed;
    }

    try {
      await targetChannel.setRateLimitPerUser(seconds, `${seconds ? `Slowmode ${seconds}s` : 'Slowmode off'} | by ${member.user.username} (${member.id})`);
    } catch (error) {
      throw new UserError(`Slowmode could not be updated: ${friendlyDiscordError(error)}`);
    }

    await logEvent(guild, {
      type: 'config',
      title: 'Changed Configuration',
      blocks: [
        kvBlock([
          ['Setting', 'Channel slowmode'],
          ['Channel', `<#${targetChannel.id}>`],
          ['Value', describeSlowmode(seconds)],
          ['Changed By', userLine(member.user)],
        ]),
      ],
    });

    await ctx.reply(
      card({
        type: 'success',
        title: 'Docke Updated Slowmode',
        icon: 'clock',
        body: seconds
          ? `> Slowmode is now **${describeSlowmode(seconds)}** in <#${targetChannel.id}>.`
          : `> Slowmode was turned **off** in <#${targetChannel.id}>.`,
        blocks: [
          kvLines([
            ['Channel', `<#${targetChannel.id}>`],
            ['Slowmode', describeSlowmode(seconds)],
          ]),
        ],
        timestamp: true,
      }),
    );
  },
};
