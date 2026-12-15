'use strict';

const { card, kvLines, escapeText } = require('../../utils/ui');
const { getPrefix } = require('../../systems/settings');
const config = require('../../config');

module.exports = {
  name: 'prefix',
  category: 'Information',
  description: 'Show the command prefix for this server.',
  usage: '.prefix',
  cooldown: 2,
  async execute(ctx) {
    const prefix = getPrefix(ctx.guild.id, config.prefix);
    const overridden = prefix !== config.prefix;
    await ctx.reply(
      card({
        type: 'info',
        title: 'Docke Prefix',
        icon: 'gear',
        iconGuild: ctx.guild?.id,
        body: kvLines([
          ['Current Prefix', `\`${escapeText(prefix, 8)}\``],
          ['Default Prefix', `\`${escapeText(config.prefix, 8)}\``],
          ['Source', overridden ? 'Server override' : 'Bot default'],
          ['Example', `\`${escapeText(prefix, 8)}help\``],
        ]),
        timestamp: true,
      }),
    );
  },
};
