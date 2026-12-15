'use strict';

const { PermissionFlagsBits, ChannelType } = require('discord.js');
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

const RESTORE_FLAGS = [
  'SendMessages',
  'SendMessagesInThreads',
  'CreatePublicThreads',
  'CreatePrivateThreads',
  'ViewChannel',
  'AddReactions',
];

module.exports = {
  name: 'unlock',
  category: 'Moderation',
  description: 'Unlock a channel and restore its previous permissions.',
  usage: '.unlock [channel]',
  aliases: ['unlockchannel'],
  permissions: ['ManageChannels'],
  botPermissions: ['ManageChannels'],
  cooldown: 3,
  async execute(ctx) {
    const { guild, member } = ctx;
    const target = await resolveTarget(ctx);
    if (!target) throw new UserError('That channel could not be found in this server.');
    if (!LOCKED_CHANNEL_TYPES.includes(target.type)) {
      throw new UserError('Only text, announcement, forum or media channels can be unlocked.');
    }

    const me = guild.members.me;
    const perms = target.permissionsFor?.(me);
    if (!perms || !perms.has(PermissionFlagsBits.ManageChannels) || !perms.has(PermissionFlagsBits.ManageRoles)) {
      throw new UserError('I need **Manage Channels** and **Manage Roles** in that channel to unlock it.');
    }

    const everyone = guild.roles?.everyone || guild.roles?.cache?.get(guild.id);
    if (!everyone) throw new UserError('I could not find the @everyone role for this server.');

    const stored = getSetting(guild.id, lockKey(target.id), null);
    // Build the restore patch from the saved overwrite state. Flags that were
    // explicitly denied before the lock stay denied; everything else is cleared
    // (null removes the overwrite so the channel inherits server defaults).
    const patch = {};
    for (const flag of RESTORE_FLAGS) patch[flag] = null;

    if (stored && stored.existed) {
      const allowed = BigInt(stored.allow || '0');
      const denied = BigInt(stored.deny || '0');
      for (const flag of RESTORE_FLAGS) {
        const bit = PermissionFlagsBits[flag];
        if (bit === undefined) continue;
        if ((denied & bit) === bit) patch[flag] = false;
        else if ((allowed & bit) === bit) patch[flag] = true;
      }
    }

    try {
      await target.permissionOverwrites.edit(everyone, patch, {
        reason: `Channel unlocked by ${member.user.username} (${member.id})`,
      });
    } catch (error) {
      throw new UserError(`The channel could not be unlocked: ${friendlyDiscordError(error)}`);
    }

    setSetting(guild.id, lockKey(target.id), null);

    await logEvent(guild, {
      type: 'config',
      title: 'Channel Unlocked',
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
        title: 'Docke Channel Unlocked',
        icon: 'lock',
        body: `> <#${target.id}> is now unlocked. Members can send messages again.`,
        blocks: [kvLines([['Channel', `<#${target.id}>`], ['Unlocked By', `<@${member.id}>`]])],
        timestamp: true,
      }),
    );
  },
  _lockKey: lockKey,
};
