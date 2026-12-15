'use strict';

const { card } = require('../../utils/ui');

module.exports = {
  name: 'coinflip',
  category: 'Fun',
  description: 'Flip a coin: heads or tails.',
  usage: '.coinflip',
  aliases: ['flip', 'coin'],
  cooldown: 1,
  async execute(ctx) {
    const result = Math.random() < 0.5 ? 'Heads' : 'Tails';
    await ctx.reply(
      card({
        type: 'neutral',
        title: 'Docke Coin Flip',
        icon: 'fun',
        iconGuild: ctx.guild?.id,
        body: `> The coin landed on **${result}**.`,
        timestamp: true,
      }),
    );
  },
};
