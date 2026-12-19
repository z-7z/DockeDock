'use strict';

const config = require('../../config');
const { UserError } = require('../../utils/errors');
const { card, escapeText, payloadFromCard } = require('../../utils/ui');

const PAGE_SIZE = 10;

function buildServersCard(guilds, page, totalPages) {
  const start = (page - 1) * PAGE_SIZE;
  const lines = guilds.slice(start, start + PAGE_SIZE).map((guild, index) => {
    const number = start + index + 1;
    const members = Number.isFinite(guild.memberCount) ? guild.memberCount.toLocaleString() : 'unknown';
    return `**${number}. ${escapeText(guild.name || 'Unnamed server', 90)}** · ${members} members · \`${guild.id}\``;
  });
  return card({
    type: 'info',
    title: 'Docke Bot Servers',
    icon: 'stats',
    body: `> The bot is currently in **${guilds.length.toLocaleString()} servers**.\n\n${lines.join('\n') || 'No servers found.'}`,
    blocks: [`Page **${page}/${totalPages}** · Next page: \`.servers ${page < totalPages ? page + 1 : 1}\`.`],
    timestamp: true,
  });
}

module.exports = {
  name: 'servers',
  category: 'Information',
  description: 'Bot owner only. Privately list the servers DockeDock has joined.',
  usage: '.servers [page]',
  cooldown: 3,
  async execute(ctx) {
    const userId = ctx.author?.id || ctx.member?.id;
    if (!config.ownerId || userId !== config.ownerId) {
      throw new UserError('Only the configured bot owner can use `.servers`.');
    }
    const guildCache = ctx.client?.guilds?.cache;
    if (!guildCache || typeof guildCache.values !== 'function') {
      throw new UserError('I could not read the server list right now.');
    }

    const guilds = [...guildCache.values()].sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
    const totalPages = Math.max(1, Math.ceil(guilds.length / PAGE_SIZE));
    const requestedPage = ctx.args?.[0] === undefined ? 1 : Number(ctx.args[0]);
    if (!Number.isInteger(requestedPage) || requestedPage < 1 || requestedPage > totalPages || ctx.args?.length > 1) {
      throw new UserError(`Choose a page from **1** to **${totalPages}**.\n\n**Usage**\n\`.servers [page]\``);
    }

    try {
      await ctx.author.send(payloadFromCard(buildServersCard(guilds, requestedPage, totalPages)));
    } catch {
      throw new UserError('I could not DM you the server list. Enable direct messages from server members, then try again.');
    }

    await ctx.reply(card({
      type: 'success',
      title: 'Docke Sent Server List',
      icon: 'safe',
      iconGuild: ctx.guild?.id,
      body: `> I privately sent you page **${requestedPage}/${totalPages}** of the server list. Total: **${guilds.length.toLocaleString()} servers**.`,
      timestamp: true,
    }));
  },
  buildServersCard,
  PAGE_SIZE,
};
