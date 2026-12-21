'use strict';

const { extractUserTarget } = require('../../utils/parse');
const { UserError } = require('../../utils/errors');
const { card, escapeText } = require('../../utils/ui');
const db = require('../../utils/db');

module.exports = {
  name: 'faststats',
  category: 'Fun',
  description: 'Show the Fast leaderboard or saved wins and best reaction time for a member.',
  usage: '.faststats [@user]',
  cooldown: 3,
  async execute(ctx) {
    const targetId = extractUserTarget(ctx.rawArgs, ctx.guild).id;
    if (targetId) {
      const score = db.getFastScore(ctx.guild.id, targetId);
      if (!score) throw new UserError('That player has no saved Fast wins in this server yet.');
      await ctx.reply(card({
        type: 'info', title: 'Docke Fast Player Stats', icon: 'stats', iconGuild: ctx.guild.id,
        body: `**${escapeText(score.username, 80)}**\nWins: **${score.wins}** · Best reaction: **${score.best_ms} ms** · Average winning reaction: **${Math.round(score.total_ms / score.wins)} ms**`,
        timestamp: true,
      }));
      return;
    }

    const scores = db.listFastScores(ctx.guild.id, 10);
    if (!scores.length) throw new UserError('No Fast wins have been recorded in this server. Start a round with `.fast`.');
    const rows = scores.map((score, index) => `**${index + 1}. ${escapeText(score.username, 64)}** · ${score.wins} wins · best ${score.best_ms} ms`);
    await ctx.reply(card({
      type: 'info', title: 'Docke Fast Leaderboard', icon: 'stats', iconGuild: ctx.guild.id,
      body: rows.join('\n'), timestamp: true,
    }));
  },
};
