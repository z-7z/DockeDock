'use strict';

const { card, kvLines } = require('../../utils/ui');

module.exports = {
  name: 'membercount',
  category: 'Information',
  description: 'Show the number of members in this server.',
  usage: '.membercount',
  aliases: ['members'],
  cooldown: 2,
  async execute(ctx) {
    const { guild } = ctx;
    const total = guild.memberCount;
    let detail = '';
    try {
      if (guild.members.cache.size >= total * 0.8 && total > 0) {
        const bots = guild.members.cache.filter(member => member.user.bot).size;
        detail = kvLines([
          ['Total Members', `${total}`],
          ['Humans', `${guild.members.cache.size - bots}`],
          ['Bots', `${bots}`],
        ]);
      } else {
        detail = kvLines([['Total Members', `${total}`]]);
      }
    } catch {
      detail = kvLines([['Total Members', `${total}`]]);
    }
    await ctx.reply(
      card({
        type: 'info',
        title: 'Docke Counted Members',
        icon: 'user',
        iconGuild: ctx.guild?.id,
        body: detail,
        timestamp: true,
      }),
    );
  },
};
