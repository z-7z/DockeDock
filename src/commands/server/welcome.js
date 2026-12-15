'use strict';

const { UserError } = require('../../utils/errors');
const { card } = require('../../utils/ui');
const { extractChannelTarget } = require('../../utils/parse');
const { resolveChannel } = require('../../utils/discord');
const { logEvent, kvBlock, userLine } = require('../../systems/modlog');
const {
  getWelcomeChannelId,
  setWelcomeChannelId,
  getWelcomeMessage,
  setWelcomeMessage,
} = require('../../systems/settings');
const {
  MAX_MESSAGE_LENGTH,
  DEFAULT_WELCOME_MESSAGE,
  buildWelcomeStatusCard,
  buildWelcomeCard,
  renderWelcomeText,
} = require('../../systems/welcome');
const { payloadFromCard } = require('../../utils/ui');

module.exports = {
  name: 'welcome',
  category: 'Server Management',
  description: 'Set a welcome channel and message posted when a new member joins.',
  usage: '.welcome [#channel] <message>  •  .welcome status  •  .welcome test  •  .welcome off',
  aliases: ['welcomechannel'],
  permissions: ['ManageGuild'],
  cooldown: 3,
  async execute(ctx) {
    const { guild, member, rawArgs, prefix } = ctx;
    const action = (ctx.args[0] || '').toLowerCase();

    if (!rawArgs.trim() || action === 'status') {
      await ctx.reply(buildWelcomeStatusCard(guild));
      return;
    }

    if (action === 'test') {
      const channelId = getWelcomeChannelId(guild.id);
      if (!channelId) {
        throw new UserError('No welcome channel is configured yet. Use `.welcome #channel <message>` first.');
      }
      const channel = await resolveChannel(guild, channelId);
      if (!channel) throw new UserError('The configured welcome channel no longer exists.');
      const template = getWelcomeMessage(guild.id) || DEFAULT_WELCOME_MESSAGE;
      const built = buildWelcomeCard({
        guildId: guild.id,
        template,
        context: {
          userMention: `<@${member.id}>`,
          username: member.user?.username || 'member',
          serverName: guild.name,
          memberCount: guild.memberCount,
        },
      });
      const testPayload = payloadFromCard(built);
      testPayload.allowedMentions = { parse: [], users: [member.id], roles: [], repliedUser: false };
      await channel.send(testPayload);
      await ctx.reply(
        card({
          type: 'success',
          title: 'Docke Sent Welcome Test',
          icon: 'megaphone',
          iconGuild: guild.id,
          body: `> A preview was posted in <#${channel.id}>.`,
          timestamp: true,
        }),
      );
      return;
    }

    if (action === 'off' || action === 'disable') {
      setWelcomeChannelId(guild.id, null);
      await logEvent(guild, {
        type: 'info',
        title: 'Changed Configuration',
        blocks: [
          kvBlock([
            ['Setting', 'Welcome messages'],
            ['Value', 'Disabled'],
            ['Changed By', userLine(member.user)],
          ]),
        ],
      });
      await ctx.reply(buildWelcomeStatusCard(guild));
      return;
    }

    // `.welcome [#channel] <message>` — a channel mention is optional.
    const { id: channelId, rest } = extractChannelTarget(rawArgs);
    let channel = ctx.channel || null;
    if (channelId) {
      channel = await resolveChannel(guild, channelId);
      if (!channel) throw new UserError('That channel could not be found in this server.');
      if (typeof channel.isTextBased === 'function' && !channel.isTextBased()) {
        throw new UserError('The welcome channel must be a regular text channel.');
      }
      setWelcomeChannelId(guild.id, channel.id);
    }
    if (!channel) throw new UserError('The welcome channel could not be found.');

    const message = String(rest || '').trim();
    if (!message) {
      // Only a channel was changed: keep (or fall back to) the saved message.
      if (!channelId) {
        throw new UserError(`Give the welcome message.\n\n**Usage**\n\`${prefix}welcome #channel Welcome {user} to {server}!\``);
      }
      await logEvent(guild, {
        type: 'info',
        title: 'Changed Configuration',
        blocks: [
          kvBlock([
            ['Setting', 'Welcome channel'],
            ['Value', `<#${channel.id}>`],
            ['Changed By', userLine(member.user)],
          ]),
        ],
      });
      await ctx.reply(buildWelcomeStatusCard(guild));
      return;
    }
    if (message.length > MAX_MESSAGE_LENGTH) {
      throw new UserError(`The welcome message can be at most ${MAX_MESSAGE_LENGTH} characters long.`);
    }

    setWelcomeChannelId(guild.id, channel.id);
    setWelcomeMessage(guild.id, message);

    await logEvent(guild, {
      type: 'info',
      title: 'Changed Configuration',
      blocks: [
        kvBlock([
          ['Setting', 'Welcome messages'],
          ['Value', `Enabled in <#${channel.id}>`],
          ['Message', message],
          ['Changed By', userLine(member.user)],
        ]),
      ],
    });

    await ctx.reply(
      card({
        type: 'success',
        title: 'Docke Updated Welcome',
        icon: 'megaphone',
        iconGuild: guild.id,
        body: `> New members will be welcomed in <#${channel.id}>.`,
        blocks: [
          `**Preview**\n> ${renderWelcomeText(message, {
            userMention: `<@${member.id}>`,
            username: member.user?.username || 'member',
            serverName: guild.name,
            memberCount: guild.memberCount,
          })}`,
          '-# `.welcome test` posts a real preview in the channel.',
        ],
        timestamp: true,
      }),
    );
  },
};
