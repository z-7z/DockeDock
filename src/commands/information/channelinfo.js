'use strict';

const { extractChannelTarget } = require('../../utils/parse');
const { card, escapeText, kvLines } = require('../../utils/ui');
const { resolveChannel, channelTypeLabel } = require('../../utils/discord');
const { fullTimestamp, relativeTimestamp } = require('../../utils/time');

module.exports = {
  name: 'channelinfo',
  category: 'Information',
  description: 'Show details about a channel.',
  usage: '.channelinfo [channel]',
  aliases: ['cinfo'],
  cooldown: 2,
  async execute(ctx) {
    const { guild, channel, rawArgs } = ctx;
    const { id } = extractChannelTarget(rawArgs);
    const target = id ? await resolveChannel(guild, id) : channel;
    if (!target) {
      await ctx.reply(
        card({ type: 'error', title: 'Docke Error', body: 'That channel could not be found in this server.', timestamp: true }),
      );
      return;
    }

    const lines = [
      ['Channel Name', escapeText(target.name || 'Unknown', 100)],
      ['Channel ID', `\`${target.id}\``],
      ['Type', channelTypeLabel(target.type)],
      ['Category', target.parent?.name ? escapeText(target.parent.name, 80) : 'None'],
      ['Created', `${fullTimestamp(target.createdTimestamp)} (${relativeTimestamp(target.createdTimestamp)})`],
    ];
    if (typeof target.rateLimitPerUser === 'number') {
      lines.push(['Slowmode', target.rateLimitPerUser ? `${target.rateLimitPerUser}s` : 'Off']);
    }
    if (typeof target.nsfw === 'boolean') lines.push(['Age Restricted', target.nsfw ? 'Yes' : 'No']);
    if (typeof target.topic === 'string' && target.topic.trim()) lines.push(['Topic', escapeText(target.topic, 300)]);
    if (typeof target.userLimit === 'number' && target.userLimit) lines.push(['User Limit', `${target.userLimit}`]);
    if (typeof target.bitrate === 'number') lines.push(['Bitrate', `${Math.round(target.bitrate / 1000)} kbps`]);

    await ctx.reply(
      card({
        type: 'info',
        title: 'Docke Channel Info',
        blocks: [kvLines(lines)],
        timestamp: true,
      }),
    );
  },
};
