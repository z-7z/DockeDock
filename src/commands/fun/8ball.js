'use strict';

const { card, escapeText } = require('../../utils/ui');
const { UserError } = require('../../utils/errors');

const ANSWERS = [
  'Yes, definitely.',
  'It is certain.',
  'Without a doubt.',
  'Yes.',
  'Most likely.',
  'Signs point to yes.',
  'Ask again later.',
  'I cannot predict right now.',
  'Better not tell you now.',
  'Do not count on it.',
  'My reply is no.',
  'Very doubtful.',
  'Absolutely not.',
];

module.exports = {
  name: '8ball',
  category: 'Fun',
  description: 'Ask the magic 8-ball a question.',
  usage: '.8ball <question>',
  aliases: ['eightball'],
  cooldown: 2,
  async execute(ctx) {
    const question = String(ctx.rawArgs || '').trim();
    if (!question) {
      throw new UserError('Ask a question.\n\n**Usage**\n`.8ball Will we hit 1000 members?`');
    }
    const answer = ANSWERS[Math.floor(Math.random() * ANSWERS.length)];
    await ctx.reply(
      card({
        type: 'neutral',
        title: 'Docke 8-Ball',
        icon: 'fun',
        iconGuild: ctx.guild?.id,
        body: `**Question**\n${escapeText(question, 300)}\n\n**Answer**\n${answer}`,
        timestamp: true,
      }),
    );
  },
};
