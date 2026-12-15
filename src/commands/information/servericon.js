'use strict';

const { card, escapeText, kvLines } = require('../../utils/ui');

module.exports = {
  name: 'servericon',
  category: 'Information',
  description: 'Show this server icon.',
  usage: '.servericon',
  aliases: ['icon'],
  cooldown: 2,
  async execute(ctx) {
    const { guild } = ctx;
    const icon = guild.iconURL({ extension: 'png', size: 1024 });
    if (!icon) {
      await ctx.reply(
        card({
          type: 'warning',
          title: 'Docke Warning',
          body: `**${escapeText(guild.name, 100)}** does not have a server icon.`,
          timestamp: true,
        }),
      );
      return;
    }
    await ctx.reply(
      card({
        type: 'info',
        title: 'Docke Server Icon',
        body: kvLines([['Server', `${escapeText(guild.name, 100)} (${guild.id})`]]),
        media: [{ url: icon, description: 'Server icon' }],
        timestamp: true,
      }),
    );
  },
};
