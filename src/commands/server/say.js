'use strict';

const { PermissionFlagsBits } = require('discord.js');
const { UserError } = require('../../utils/errors');
const { extractChannelTarget } = require('../../utils/parse');
const { resolveChannel, hasPermission } = require('../../utils/discord');
const { buildSayPanel } = require('../../systems/say');

module.exports = {
  name: 'say',
  category: 'Server Management',
  description: 'Send a message on behalf of the server owner (Administrator only).',
  usage: '.say [#channel]',
  permissions: ['Administrator'],
  adminOnly: true,
  botPermissions: ['SendMessages'],
  cooldown: 3,
  async execute(ctx) {
    const { guild, member, rawArgs } = ctx;

    // Administrator only — regular members can never use this command.
    if (!hasPermission(member, PermissionFlagsBits.Administrator)) {
      throw new UserError('You need the **Administrator** permission to use `.say`.', { title: 'Docke Error' });
    }

    // Optional target channel: `.say #channel`. Without it the message goes to
    // the channel the command was used in.
    const { id } = extractChannelTarget(rawArgs);
    let channel = ctx.channel || null;
    if (id) {
      channel = await resolveChannel(guild, id);
      if (!channel) throw new UserError('That channel could not be found.');
    }
    if (!channel) throw new UserError('The target channel could not be found.');

    // Per-channel permission check when the channel object supports it.
    const me = guild.members?.me;
    if (me && channel.permissionsFor && typeof channel.permissionsFor === 'function') {
      let allowed = true;
      try {
        const perms = channel.permissionsFor(me);
        if (perms && typeof perms.has === 'function') allowed = perms.has(PermissionFlagsBits.SendMessages);
      } catch {
        allowed = true;
      }
      if (!allowed) {
        throw new UserError(
          `I cannot send messages in <#${channel.id}>. Check my **Send Messages** permission there.`,
        );
      }
    }

    await ctx.reply(buildSayPanel(channel.id, guild));
  },
};
