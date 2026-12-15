'use strict';

const { extractUserTarget } = require('../../utils/parse');
const { card, escapeText } = require('../../utils/ui');
const { resolveMember } = require('../../utils/discord');

const COMPLIMENTS = [
  'is one of the sharpest people in this server.',
  'always brings good energy to every conversation.',
  'has a great sense of humor.',
  'is a reliable teammate everyone appreciates.',
  'makes the community better just by being here.',
  'asks thoughtful questions and helps others grow.',
  'has impressive attention to detail.',
  'keeps things calm and friendly wherever they go.',
  'is a great person to have around.',
  'shares knowledge without hesitation.',
];

module.exports = {
  name: 'compliment',
  category: 'Fun',
  description: 'Give another member a compliment.',
  usage: '.compliment [@user]',
  aliases: ['praise'],
  cooldown: 3,
  async execute(ctx) {
    const { guild, rawArgs, member, author } = ctx;
    const { id } = extractUserTarget(rawArgs, guild);
    let targetUser = author;
    if (id) {
      const target = await resolveMember(guild, id);
      if (target) targetUser = target.user;
    }
    const line = COMPLIMENTS[Math.floor(Math.random() * COMPLIMENTS.length)];
    await ctx.reply(
      card({
        type: 'success',
        title: 'Docke Compliment',
        icon: 'fun',
        iconGuild: ctx.guild?.id,
        body: `**${escapeText(targetUser.username, 64)}** ${line}`,
        timestamp: true,
      }),
    );
    void member;
  },
};
