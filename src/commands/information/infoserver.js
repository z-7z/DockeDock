'use strict';

const { ChannelType } = require('discord.js');
const { card, escapeText, kvLines } = require('../../utils/ui');
const { fullTimestamp, relativeTimestamp } = require('../../utils/time');

module.exports = {
  name: 'infoserver',
  category: 'Information',
  description: 'Show detailed information about this server.',
  usage: '.infoserver',
  aliases: ['serverinfo', 'server'],
  cooldown: 3,
  async execute(ctx) {
    const { guild, client } = ctx;

    let ownerText = `<@${guild.ownerId}>`;
    try {
      const owner = await guild.fetchOwner();
      if (owner?.user) ownerText = `${escapeText(owner.user.username, 64)} (${owner.id})`;
    } catch {
      // keep mention fallback
    }

    let botCount = 'Unavailable';
    let humanCount = 'Unavailable';
    try {
      if (guild.members.cache.size >= guild.memberCount * 0.8 && guild.memberCount > 0) {
        const bots = guild.members.cache.filter(member => member.user.bot).size;
        botCount = `${bots}`;
        humanCount = `${guild.members.cache.size - bots}`;
      }
    } catch {
      // ignore
    }

    const channels = [...guild.channels.cache.values()];
    const textChannels = channels.filter(channel =>
      [ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildForum, ChannelType.GuildMedia].includes(channel.type),
    ).length;
    const voiceChannels = channels.filter(channel =>
      [ChannelType.GuildVoice, ChannelType.GuildStageVoice].includes(channel.type),
    ).length;
    const categories = channels.filter(channel => channel.type === ChannelType.GuildCategory).length;

    const lines = [
      ['Server Name', escapeText(guild.name, 100)],
      ['Server ID', `\`${guild.id}\``],
      ['Owner', ownerText],
      ['Member Count', `${guild.memberCount}`],
      ['Human Count', humanCount],
      ['Bot Count', botCount],
      ['Role Count', `${guild.roles.cache.size}`],
      ['Text Channels', `${textChannels}`],
      ['Voice Channels', `${voiceChannels}`],
      ['Categories', `${categories}`],
      ['Emoji Count', `${guild.emojis.cache.size}`],
      ['Sticker Count', `${guild.stickers.cache.size}`],
      ['Boost Level', `${guild.premiumTier} (${guild.premiumSubscriptionCount || 0} boosts)`],
      ['Created', `${fullTimestamp(guild.createdTimestamp)} (${relativeTimestamp(guild.createdTimestamp)})`],
    ];

    const thumbnail = guild.iconURL({ extension: 'png', size: 256 }) || null;

    await ctx.reply(
      card({
        type: 'info',
        title: 'Docke Server Info',
        icon: 'info',
        iconGuild: ctx.guild?.id,
        thumbnail: thumbnail ? { url: thumbnail, description: 'Server icon' } : null,
        blocks: [
          kvLines(lines),
          botCount === 'Unavailable'
            ? '-# Bot and human counts need a fuller member cache. They appear automatically after the member cache is populated.'
            : '',
        ].filter(Boolean),
        timestamp: true,
      }),
    );

    void client;
  },
};
