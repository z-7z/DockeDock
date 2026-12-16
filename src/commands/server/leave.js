'use strict';

const { UserError } = require('../../utils/errors');
const { card } = require('../../utils/ui');
const { extractChannelTarget } = require('../../utils/parse');
const { resolveChannel } = require('../../utils/discord');
const { logEvent, kvBlock, userLine } = require('../../systems/modlog');
const {
  getLeaveChannelId,
  setLeaveChannelId,
  getLeaveMessage,
  setLeaveMessage,
} = require('../../systems/settings');
const {
  MAX_MESSAGE_LENGTH,
  DEFAULT_LEAVE_MESSAGE,
  renderWelcomeText,
  buildLeaveCard,
} = require('../../systems/welcome');
const { payloadFromCard } = require('../../utils/ui');

module.exports = {
  name: 'leave',
  category: 'Server Management',
  description: 'Set a leave channel and message posted when a member leaves.',
  usage: '.leave [#channel] <message>  •  .leave status  •  .leave test  •  .leave off',
  aliases: ['leavechannel', 'goodbye'],
  permissions: ['ManageGuild'],
  cooldown: 3,
  async execute(ctx) {
    const { guild, member, rawArgs, prefix } = ctx;
    const action = (ctx.args[0] || '').toLowerCase();

    const statusCard = () => {
      const channelId = getLeaveChannelId(guild.id);
      const message = getLeaveMessage(guild.id) || DEFAULT_LEAVE_MESSAGE;
      return card({
        type: 'info',
        title: 'Docke Leave',
        icon: 'user',
        iconGuild: guild.id,
        body: '> Leave messages are posted when a member leaves.',
        blocks: [
          `\`Leave Channel\`  ${channelId ? `<#${channelId}>` : 'Not configured'}`,
          `\`Message\`  ${require('../../utils/ui').escapeText(message, MAX_MESSAGE_LENGTH)}`,
          '-# `.leave #channel <message>` sets it • `.leave test` sends a preview • `.leave off` disables it.',
        ],
        timestamp: true,
      });
    };

    if (!rawArgs.trim() || action === 'status') {
      await ctx.reply(statusCard());
      return;
    }

    if (action === 'test') {
      const channelId = getLeaveChannelId(guild.id);
      if (!channelId) {
        throw new UserError('No leave channel is configured yet. Use `.leave #channel <message>` first.');
      }
      const channel = await resolveChannel(guild, channelId);
      if (!channel) throw new UserError('The configured leave channel no longer exists.');
      const template = getLeaveMessage(guild.id) || DEFAULT_LEAVE_MESSAGE;
      const built = buildLeaveCard({
        guildId: guild.id,
        template,
        context: {
          userMention: member.user?.username || 'member',
          username: member.user?.username || 'member',
          serverName: guild.name,
          memberCount: guild.memberCount,
        },
      });
      await channel.send(payloadFromCard(built));
      await ctx.reply(
        card({
          type: 'success',
          title: 'Docke Sent Leave Test',
          icon: 'user',
          iconGuild: guild.id,
          body: `> A preview was posted in <#${channel.id}>.`,
          timestamp: true,
        }),
      );
      return;
    }

    if (action === 'off' || action === 'disable') {
      setLeaveChannelId(guild.id, null);
      await logEvent(guild, {
        type: 'info',
        title: 'Changed Configuration',
        blocks: [
          kvBlock([
            ['Setting', 'Leave messages'],
            ['Value', 'Disabled'],
            ['Changed By', userLine(member.user)],
          ]),
        ],
      });
      await ctx.reply(statusCard());
      return;
    }

    // `.leave [#channel] <message>` — a channel mention is optional.
    const { id: channelId, rest } = extractChannelTarget(rawArgs);
    let channel = ctx.channel || null;
    if (channelId) {
      channel = await resolveChannel(guild, channelId);
      if (!channel) throw new UserError('That channel could not be found in this server.');
      if (typeof channel.isTextBased === 'function' && !channel.isTextBased()) {
        throw new UserError('The leave channel must be a regular text channel.');
      }
      setLeaveChannelId(guild.id, channel.id);
    }
    if (!channel) throw new UserError('The leave channel could not be found.');

    const message = String(rest || '').trim();
    if (!message) {
      if (!channelId) {
        throw new UserError(`Give the leave message.\n\n**Usage**\n\`${prefix}leave #channel Goodbye {name}! We are now {count} members.\``);
      }
      await logEvent(guild, {
        type: 'info',
        title: 'Changed Configuration',
        blocks: [
          kvBlock([
            ['Setting', 'Leave channel'],
            ['Value', `<#${channel.id}>`],
            ['Changed By', userLine(member.user)],
          ]),
        ],
      });
      await ctx.reply(statusCard());
      return;
    }
    if (message.length > MAX_MESSAGE_LENGTH) {
      throw new UserError(`The leave message can be at most ${MAX_MESSAGE_LENGTH} characters long.`);
    }

    setLeaveChannelId(guild.id, channel.id);
    setLeaveMessage(guild.id, message);

    await logEvent(guild, {
      type: 'info',
      title: 'Changed Configuration',
      blocks: [
        kvBlock([
          ['Setting', 'Leave messages'],
          ['Value', `Enabled in <#${channel.id}>`],
          ['Message', message],
          ['Changed By', userLine(member.user)],
        ]),
      ],
    });

    await ctx.reply(
      card({
        type: 'success',
        title: 'Docke Updated Leave',
        icon: 'user',
        iconGuild: guild.id,
        body: `> Leaving members will be announced in <#${channel.id}>.`,
        blocks: [
          `**Preview**\n> ${renderWelcomeText(message, {
            userMention: member.user?.username || 'member',
            username: member.user?.username || 'member',
            serverName: guild.name,
            memberCount: guild.memberCount,
          })}`,
          '-# `.leave test` posts a real preview in the channel.',
        ],
        timestamp: true,
      }),
    );
  },
};
