'use strict';

const { PermissionFlagsBits } = require('discord.js');
const { extractChannelTarget } = require('../../utils/parse');
const { UserError } = require('../../utils/errors');
const { card, kvLines } = require('../../utils/ui');
const { setLogChannelId, getLogChannelId } = require('../../systems/settings');
const { logEvent, kvBlock, userLine } = require('../../systems/modlog');
const { resolveChannel } = require('../../utils/discord');

module.exports = {
  name: 'setlogs',
  category: 'Server Management',
  description: 'Set the moderation log channel for this server.',
  usage: '.setlogs #channel',
  permissions: ['Administrator'],
  botPermissions: ['ViewChannel', 'SendMessages'],
  cooldown: 3,
  async execute(ctx) {
    const { guild, member, rawArgs } = ctx;
    if (!rawArgs.trim()) {
      const current = getLogChannelId(guild.id);
      await ctx.reply(
        card({
          type: 'info',
          title: 'Docke Logs',
          icon: 'gear',
          iconGuild: ctx.guild?.id,
          body: kvLines([
            ['Log Channel', current ? `<#${current}>` : 'Not configured'],
            ['Usage', '`.setlogs #channel`'],
          ]),
          timestamp: true,
        }),
      );
      return;
    }

    const { id } = extractChannelTarget(rawArgs);
    if (!id) throw new UserError('Mention a text channel or provide its ID.\n\n**Usage**\n`.setlogs #channel`');

    const channel = await resolveChannel(guild, id);
    if (!channel) throw new UserError('That channel could not be found in this server.');
    if (!channel.isTextBased() || channel.isVoiceBased?.() || channel.isThread?.()) {
      throw new UserError('The log channel must be a regular text channel.');
    }

    const me = guild.members.me;
    const perms = channel.permissionsFor(me);
    if (
      !perms ||
      !perms.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks])
    ) {
      throw new UserError('I need **View Channel**, **Send Messages** and **Embed Links** in that channel.');
    }

    setLogChannelId(guild.id, channel.id);

    // Confirm through the new log channel itself plus the command reply.
    await logEvent(guild, {
      type: 'info',
      title: 'Changed Configuration',
      blocks: [
        kvBlock([
          ['Setting', 'Moderation log channel'],
          ['Value', `<#${channel.id}>`],
          ['Changed By', userLine(member.user)],
        ]),
      ],
    });

    await ctx.reply(
      card({
        type: 'success',
        title: 'Docke Updated Logs',
        icon: 'gear',
        body: '> The moderation log channel was updated.',
        blocks: [kvLines([['Log Channel', `<#${channel.id}>`], ['Changed By', `<@${member.id}>`]])],
        timestamp: true,
      }),
    );
  },
};
