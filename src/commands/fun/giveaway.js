'use strict';

const { UserError } = require('../../utils/errors');
const { card, kvLines, escapeText } = require('../../utils/ui');
const { extractChannelTarget } = require('../../utils/parse');
const {
  startGiveawayPanel,
  getGiveaway,
  listGiveaways,
  endGiveaway,
  pickRandom,
  plainGiveawayLine,
} = require('../../systems/giveaway');
const {
  listGiveawayEntries,
  updateGiveaway,
} = require('../../utils/db');
const { resolveChannel } = require('../../utils/discord');

module.exports = {
  name: 'giveaway',
  category: 'Fun',
  description: 'Create and manage giveaways with a button entry and automatic winners.',
  usage: '.giveaway [#channel] | .giveaway list | .giveaway end <id> | .giveaway reroll <id>',
  aliases: ['gw', 'gway'],
  permissions: ['ManageGuild'],
  botPermissions: ['SendMessages'],
  cooldown: 3,
  async execute(ctx) {
    const { guild, rawArgs, prefix } = ctx;
    const action = (ctx.args[0] || '').toLowerCase();

    // ---- .giveaway list -------------------------------------------------
    if (action === 'list') {
      const active = listGiveaways(guild.id, 'active');
      await ctx.reply(
        card({
          type: 'info',
          title: 'Docke Giveaways',
          icon: 'fun',
          iconGuild: guild.id,
          body: active.length
            ? `> **${active.length}** active giveaway(s) in this server.`
            : '> There are no active giveaways in this server. Start one with `.giveaway`.',
          blocks: active.length ? [active.slice(0, 10).map(plainGiveawayLine).join('\n')] : [],
          timestamp: true,
        }),
      );
      return;
    }

    // ---- .giveaway end <id> / .giveaway reroll <id> ---------------------
    if (action === 'end' || action === 'reroll') {
      const id = Number.parseInt(String(ctx.args[1] || '').replace(/\D+/g, ''), 10);
      if (!Number.isFinite(id)) {
        throw new UserError(`Give the giveaway ID.\n\n**Usage**\n\`${prefix}giveaway ${action} <id>\``);
      }
      const record = getGiveaway(id);
      if (!record || record.guild_id !== guild.id) {
        throw new UserError('That giveaway could not be found in this server.');
      }

      if (action === 'end') {
        if (record.status !== 'active') throw new UserError('That giveaway already ended.');
        const updated = await endGiveaway(ctx.client, record, { actor: ctx.member.user });
        await ctx.reply(
          card({
            type: 'success',
            title: 'Docke Ended Giveaway',
            icon: 'fun',
            iconGuild: guild.id,
            body: `> Giveaway **#${updated.id}** was ended.`,
            blocks: [
              kvLines([
                ['Prize', escapeText(updated.prize, 150)],
                ['Winners', updated.winner_ids?.length ? updated.winner_ids.map(w => `<@${w}>`).join(', ') : 'No valid entries'],
              ]),
            ],
            timestamp: true,
          }),
        );
        return;
      }

      // reroll: pick fresh winners among every stored entry.
      const allEntries = listGiveawayEntries(record.id);
      if (!allEntries.length) throw new UserError('This giveaway has no entries to reroll.');
      const winners = pickRandom(allEntries, record.winners).map(entry => entry.user_id);
      const updated = updateGiveaway(record.id, {
        status: 'ended',
        winner_ids: winners,
        ended_at: record.ended_at || Date.now(),
      });
      await ctx.reply(
        card({
          type: 'success',
          title: 'Docke Rerolled Giveaway',
          icon: 'fun',
          iconGuild: guild.id,
          body: `> New winners for giveaway **#${record.id}**.`,
          blocks: [
            kvLines([
              ['Prize', escapeText(updated?.prize || record.prize, 150)],
              ['Winners', winners.length ? winners.map(w => `<@${w}>`).join(', ') : 'No valid entries'],
            ]),
          ],
          timestamp: true,
        }),
      );
      return;
    }

    // ---- .giveaway [#channel] — creation panel --------------------------
    let channel = null;
    const { id: channelId } = extractChannelTarget(rawArgs);
    if (channelId) {
      channel = await resolveChannel(guild, channelId);
      if (!channel) throw new UserError('That channel could not be found in this server.');
    }
    await startGiveawayPanel(ctx, channel);
  },
};
