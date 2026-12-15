'use strict';

const { version: djsVersion } = require('discord.js');
const { card, kvLines } = require('../../utils/ui');
const { formatUptime } = require('../../utils/time');
const config = require('../../config');
const nsfw = require('../../systems/nsfw');
const { OFFICIAL_INVITE_URL } = require('../../utils/links');

const startedAt = Date.now();

module.exports = {
  name: 'botinfo',
  category: 'Information',
  description: 'Show information about DockeDock.',
  usage: '.botinfo',
  aliases: ['about', 'info'],
  cooldown: 2,
  async execute(ctx) {
    const { client, prefix } = ctx;
    const uptime = formatUptime(Date.now() - startedAt);
    const lines = [
      ['Bot Name', client.user.username],
      ['Bot ID', `\`${client.user.id}\``],
      ['Prefix', `\`${prefix}\``],
      ['Servers', `${client.guilds.cache.size}`],
      ['Uptime', uptime],
      ['Discord Library', `discord.js v${djsVersion}`],
      ['Runtime', `Node.js ${process.version}`],
      ['Image Moderation', nsfw.isConfigured() ? 'Sightengine configured' : 'Disabled (no Sightengine credentials)'],
      ['Official Server', OFFICIAL_INVITE_URL],
    ];
    await ctx.reply(
      card({
        type: 'info',
        title: 'Docke Bot Info',
        icon: 'stats',
        iconGuild: ctx.guild?.id,
        body: kvLines(lines),
        blocks: ['> Moderation, roles, protection, information, utility and controlled server cleanup.'],
        timestamp: true,
        thumbnail: client.user.displayAvatarURL({ extension: 'png', size: 256 }),
      }),
    );
    void config;
  },
};
