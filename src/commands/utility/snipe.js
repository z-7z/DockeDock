'use strict';

const { parseCount } = require('../../utils/parse');
const { UserError } = require('../../utils/errors');
const { PermissionFlagsBits } = require('discord.js');
const {
  listDeletedMessages,
  buildSnipeCard,
  MAX_PER_CHANNEL,
} = require('../../systems/snipe');
const { hasPermission } = require('../../utils/discord');

module.exports = {
  name: 'snipe',
  category: 'Utility',
  description: 'Show the last deleted message(s) in this channel (last 10 minutes).',
  usage: '.snipe [count]',
  aliases: ['deleted', 'sniped'],
  permissions: ['ManageMessages'],
  cooldown: 3,
  async execute(ctx) {
    const { guild, channel, member, rawArgs } = ctx;
    if (!hasPermission(member, PermissionFlagsBits.ManageMessages)) {
      throw new UserError('You need the **Manage Messages** permission to use `.snipe`.');
    }
    let count = 1;
    if (String(rawArgs || '').trim()) {
      count = parseCount(rawArgs.trim(), { min: 1, max: MAX_PER_CHANNEL });
      if (!count) {
        throw new UserError(`Choose how many deleted messages to show, between **1** and **${MAX_PER_CHANNEL}**.\n\n**Usage**\n\`.snipe [count]\``);
      }
    }
    const channelId = channel?.id || ctx.message?.channelId || null;
    const entries = listDeletedMessages(channelId, count);
    await ctx.reply(buildSnipeCard(guild?.id, channelId, entries));
  },
};
