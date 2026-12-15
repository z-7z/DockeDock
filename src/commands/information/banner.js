'use strict';

const { extractUserTarget } = require('../../utils/parse');
const { card, escapeText, kvLines } = require('../../utils/ui');
const { resolveMember, resolveUser } = require('../../utils/discord');

module.exports = {
  name: 'banner',
  category: 'Information',
  description: 'Show a user banner or this server banner.',
  usage: '.banner [@user|server]',
  cooldown: 2,
  async execute(ctx) {
    const { guild, rawArgs, client } = ctx;
    const trimmed = String(rawArgs || '').trim();

    if (trimmed.toLowerCase() === 'server') {
      const banner = guild.bannerURL({ extension: 'png', size: 1024 });
      if (!banner) {
        await ctx.reply(
          card({
            type: 'warning',
            title: 'Docke Warning',
            body: `**${escapeText(guild.name, 100)}** does not have a server banner.`,
            timestamp: true,
          }),
        );
        return;
      }
      await ctx.reply(
        card({
          type: 'info',
          title: 'Docke Server Banner',
          body: kvLines([['Server', `${escapeText(guild.name, 100)} (${guild.id})`]]),
          media: [{ url: banner, description: 'Server banner' }],
          timestamp: true,
        }),
      );
      return;
    }

    const target = extractUserTarget(trimmed, guild);
    const targetId = target.id || ctx.author.id;
    const member = await resolveMember(guild, targetId);
    const user = member?.user || (await resolveUser(client, targetId));
    if (!user) {
      await ctx.reply(card({ type: 'error', title: 'Docke Error', body: 'That user could not be found.', timestamp: true }));
      return;
    }
    let fresh = user;
    try {
      if (typeof user.fetch === 'function') fresh = await user.fetch(true);
    } catch {
      fresh = user;
    }
    const banner = fresh.bannerURL?.({ extension: 'png', size: 1024 }) || null;
    if (!banner) {
      await ctx.reply(
        card({
          type: 'warning',
          title: 'Docke Warning',
          body: `**${escapeText(fresh.username, 64)}** does not have a profile banner.`,
          timestamp: true,
        }),
      );
      return;
    }
    await ctx.reply(
      card({
        type: 'info',
        title: 'Docke Banner',
        body: kvLines([['User', `${escapeText(fresh.username, 64)} (${fresh.id})`]]),
        media: [{ url: banner, description: 'User banner' }],
        timestamp: true,
      }),
    );
  },
};
