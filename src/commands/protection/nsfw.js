'use strict';

const { UserError } = require('../../utils/errors');
const { card, kvLines } = require('../../utils/ui');
const { extractChannelTarget } = require('../../utils/parse');
const {
  isNsfwModerationEnabled,
  setNsfwModeration,
  getNsfwReviewChannelId,
  setNsfwReviewChannelId,
  getLogChannelId,
} = require('../../systems/settings');
const nsfw = require('../../systems/nsfw');
const { logEvent, kvBlock, userLine } = require('../../systems/modlog');
const { resolveChannel } = require('../../utils/discord');
const config = require('../../config');

function statusCard(guild) {
  const enabled = isNsfwModerationEnabled(guild.id);
  const reviewChannel = getNsfwReviewChannelId(guild.id);
  const logChannel = getLogChannelId(guild.id);
  return card({
    type: enabled ? 'success' : 'neutral',
    title: 'Docke Image Moderation',
    icon: 'shield',
    iconGuild: guild?.id,
    blocks: [
      kvLines([
        ['Image Moderation', enabled ? 'Enabled' : 'Disabled'],
        ['Provider', 'Sightengine'],
        ['Model', config.sightengineModel],
        ['Credentials', nsfw.isConfigured() ? 'Configured' : 'Not configured'],
        ['Service Status', nsfw.isConfigured() ? (nsfw.isAvailable() ? 'Available' : 'Temporarily unavailable') : 'Disabled'],
        ['Auto-delete Threshold', `${config.nsfwHighThreshold}`],
        ['Review Threshold', `${config.nsfwReviewThreshold}`],
        ['Review Channel', reviewChannel ? `<#${reviewChannel}>` : 'Not configured'],
        ['Log Channel', logChannel ? `<#${logChannel}>` : 'Not configured'],
      ]),
      '-# High-confidence explicit images are removed. Uncertain images are sent to the review channel and never deleted automatically. Without Sightengine credentials nothing is deleted.',
    ],
    timestamp: true,
  });
}

module.exports = {
  name: 'nsfw',
  category: 'Protection',
  description: 'Configure intelligent NSFW image moderation.',
  usage: '.nsfw <on|off|status|channel #channel>',
  permissions: ['ManageGuild'],
  cooldown: 2,
  async execute(ctx) {
    const action = (ctx.args[0] || 'status').toLowerCase();
    const guild = ctx.guild;

    if (action === 'status') {
      await ctx.reply(statusCard(guild));
      return;
    }

    if (action === 'on' || action === 'off') {
      const enabled = action === 'on';
      if (enabled && !nsfw.isConfigured()) {
        throw new UserError(
          'Image moderation cannot be enabled because **SIGHTENGINE_API_USER** and **SIGHTENGINE_API_SECRET** are not configured on the bot host. Add both values from the Sightengine dashboard and restart the bot.',
        );
      }
      setNsfwModeration(guild.id, enabled);
      await logEvent(guild, {
        type: 'info',
        title: 'Configuration Changed',
        blocks: [
          kvBlock([
            ['Setting', 'Image moderation'],
            ['Value', enabled ? 'Enabled' : 'Disabled'],
            ['Changed By', userLine(ctx.member.user)],
          ]),
        ],
      });
      await ctx.reply(statusCard(guild));
      return;
    }

    if (action === 'channel' || action === 'review' || action === 'setchannel') {
      const { id } = extractChannelTarget(ctx.rawArgs.split(/\s+/).slice(1).join(' '));
      if (!id) {
        throw new UserError('Mention a channel or provide its ID.\n\n**Usage**\n`.nsfw channel #channel`');
      }
      const channel = await resolveChannel(guild, id);
      if (!channel || !channel.isTextBased()) {
        throw new UserError('That channel could not be found or is not a text channel.');
      }
      setNsfwReviewChannelId(guild.id, channel.id);
      await logEvent(guild, {
        type: 'info',
        title: 'Configuration Changed',
        blocks: [
          kvBlock([
            ['Setting', 'Image review channel'],
            ['Value', `<#${channel.id}>`],
            ['Changed By', userLine(ctx.member.user)],
          ]),
        ],
      });
      await ctx.reply(statusCard(guild));
      return;
    }

    if (action === 'clearchannel' || action === 'clear') {
      setNsfwReviewChannelId(guild.id, null);
      await ctx.reply(statusCard(guild));
      return;
    }

    throw new UserError(
      'Use `.nsfw status`, `.nsfw on`, `.nsfw off` or `.nsfw channel #channel`.',
    );
  },
};
