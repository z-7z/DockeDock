'use strict';

const { PermissionFlagsBits, ChannelType, OverwriteType } = require('discord.js');
const { extractChannelTarget } = require('../../utils/parse');
const { UserError, friendlyDiscordError } = require('../../utils/errors');
const { card, kvLines } = require('../../utils/ui');
const { resolveChannel } = require('../../utils/discord');
const { logEvent, kvBlock, userLine } = require('../../systems/modlog');
const { getSetting, setSetting } = require('../../systems/settings');

const LOCKED_CHANNEL_TYPES = [ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildForum, ChannelType.GuildMedia];

function lockKey(channelId) {
  return `lock_state:${channelId}`;
}

function resolveTarget(ctx) {
  const { guild, channel, rawArgs } = ctx;
  const { id } = extractChannelTarget(rawArgs);
  if (!id) return channel;
  return resolveChannel(guild, id);
}

module.exports = {
  name: 'lock',
  category: 'Moderation',
  description: 'Lock a channel so members cannot send messages.',
  usage: '.lock [channel]',
  aliases: ['lockchannel'],
  permissions: ['ManageChannels'],
  botPermissions: ['ManageChannels'],
  cooldown: 3,
  async execute(ctx) {
    const { guild, member } = ctx;
    const target = await resolveTarget(ctx);
    if (!target) throw new UserError('That channel could not be found in this server.');
    if (!LOCKED_CHANNEL_TYPES.includes(target.type)) {
      throw new UserError('Only text, announcement, forum or media channels can be locked.');
    }

    const me = guild.members.me;
    const perms = target.permissionsFor?.(me);
    if (!perms || !perms.has(PermissionFlagsBits.ManageChannels) || !perms.has(PermissionFlagsBits.ManageRoles)) {
      throw new UserError('I need **Manage Channels** and **Manage Roles** in that channel to lock it.');
    }

    const everyone = guild.roles?.everyone || guild.roles?.cache?.get(guild.id);
    if (!everyone) throw new UserError('I could not find the @everyone role for this server.');

    const existing = target.permissionOverwrites?.cache?.get(guild.id);
    const previous = {
      allow: existing?.allow?.bitfield !== undefined ? String(existing.allow.bitfield) : String(existing?.allow || 0),
      deny: existing?.deny?.bitfield !== undefined ? String(existing.deny.bitfield) : String(existing?.deny || 0),
      existed: Boolean(existing),
    };

    // Remember the state only the first time the channel is locked.
    if (!getSetting(guild.id, lockKey(target.id), null)) {
      setSetting(guild.id, lockKey(target.id), previous);
    }

    try {
      await target.permissionOverwrites.edit(
        everyone,
        { SendMessages: false, SendMessagesInThreads: false, CreatePublicThreads: false, CreatePrivateThreads: false },
        { type: OverwriteType.Role, reason: `Channel locked by ${member.user.username} (${member.id})` },
      );
    } catch (error) {
      throw new UserError(`The channel could not be locked: ${friendlyDiscordError(error)}`);
    }

    await logEvent(guild, {
      type: 'config',
      title: 'Locked Channel',
      blocks: [
        kvBlock([
          ['Channel', `<#${target.id}>`],
          ['Changed By', userLine(member.user)],
        ]),
      ],
    });

    await ctx.reply(
      card({
        type: 'success',
        title: 'Docke Locked Channel',
        icon: 'lock',
        iconGuild: guild.id,
        body: `> <#${target.id}> is now locked. Members can no longer send messages there.`,
        blocks: [kvLines([['Channel', `<#${target.id}>`], ['Locked By', `<@${member.id}>`], ['Unlock', `.unlock <#${target.id}>`]])],
        timestamp: true,
      }),
    );
  },
  _lockKey: lockKey,
};
