'use strict';

const { card, kvLines } = require('../../utils/ui');
const { parseCount } = require('../../utils/parse');

module.exports = {
  name: 'dice',
  category: 'Fun',
  description: 'Roll one or more six-sided dice.',
  usage: '.dice [count]',
  aliases: ['roll', 'd6'],
  cooldown: 1,
  async execute(ctx) {
    const count = ctx.rawArgs.trim() ? parseCount(ctx.rawArgs.trim(), { min: 1, max: 10 }) : 1;
    if (!count) {
      await ctx.reply(
        card({
          type: 'warning',
          title: 'Docke Warning',
          body: 'Choose how many dice to roll, between **1** and **10**.\n\n**Usage**\n`.dice 3`',
          timestamp: true,
        }),
      );
      return;
    }
    const rolls = Array.from({ length: count }, () => 1 + Math.floor(Math.random() * 6));
    const total = rolls.reduce((sum, value) => sum + value, 0);
    await ctx.reply(
      card({
        type: 'neutral',
        title: 'Docke Dice',
        icon: 'fun',
        iconGuild: ctx.guild?.id,
        body: kvLines([
          ['Dice', rolls.join(', ')],
          ['Count', `${count}`],
          ['Total', `${total}`],
        ]),
        timestamp: true,
      }),
    );
  },
};
