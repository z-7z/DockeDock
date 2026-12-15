'use strict';

const { PermissionFlagsBits } = require('discord.js');
const { UserError } = require('../../utils/errors');
const { card, kvLines, escapeText } = require('../../utils/ui');
const {
  isAntiraidEnabled,
  setAntiraid,
  getJoinRateLimit,
  setJoinRateLimit,
  getRaidModeUntil,
} = require('../../systems/settings');
const { listAllowedBots, allowBot, removeAllowedBot, restoreRaidMode } = require('../../systems/antiraid');
const { logEvent, kvBlock, userLine } = require('../../systems/modlog');
const { resolveUser } = require('../../utils/discord');
const { parseCount } = require('../../utils/parse');

function statusCard(guild) {
  const enabled = isAntiraidEnabled(guild.id);
  const allowed = listAllowedBots(guild.id);
  const raidUntil = getRaidModeUntil(guild.id);
  const raidActive = raidUntil > Date.now();
  return card({
    type: enabled ? 'success' : 'neutral',
    title: 'Docke Anti-Raid',
    icon: 'shield',
    iconGuild: guild?.id,
    blocks: [
      kvLines([
        ['Anti-Raid', enabled ? 'Enabled' : 'Disabled'],
        ['Unauthorized Bot Removal', enabled ? 'Active when I have Kick Members and role hierarchy' : 'Inactive'],
        ['Raid Mode', raidActive ? `Active until <t:${Math.floor(raidUntil / 1000)}:R>` : 'Inactive'],
        ['Join Spike Threshold', `${getJoinRateLimit(guild.id)} joins per minute`],
        ['Trusted Bots', allowed.length ? allowed.map(row => `<@${row.bot_id}> \`${row.bot_id}\``).join('\n') : 'None'],
      ]),
      '-# Human members are never kicked by anti-raid. Only unapproved bots are removed.',
    ],
    timestamp: true,
  });
}

module.exports = {
  name: 'antiraid',
  category: 'Protection',
  description: 'Configure anti-raid and unauthorized bot protection.',
  usage: '.antiraid <on|off|status|allow <bot-id>|remove <bot-id>|list|limit <n>|endraid>',
  permissions: ['ManageGuild'],
  cooldown: 2,
  async execute(ctx) {
    const { guild, member, client } = ctx;
    const action = (ctx.args[0] || 'status').toLowerCase();
    const arg1 = ctx.args[1];

    if (action === 'status') {
      await ctx.reply(statusCard(guild));
      return;
    }

    if (action === 'on' || action === 'off') {
      const enabled = action === 'on';
      setAntiraid(guild.id, enabled);
      await logEvent(guild, {
        type: 'info',
        title: 'Configuration Changed',
        blocks: [
          kvBlock([
            ['Setting', 'Anti-raid'],
            ['Value', enabled ? 'Enabled' : 'Disabled'],
            ['Changed By', userLine(member.user)],
          ]),
        ],
      });
      await ctx.reply(statusCard(guild));
      return;
    }

    if (action === 'allow') {
      const botId = String(arg1 || '').replace(/[^0-9]/g, '');
      if (!botId || botId.length < 15) {
        throw new UserError('Provide a valid bot user ID.\n\n**Usage**\n`.antiraid allow <bot-id>`');
      }
      if (botId === client.user.id) throw new UserError('I am already trusted.');
      const user = await resolveUser(client, botId);
      if (!user) throw new UserError('That user ID could not be resolved.');
      if (!user.bot) throw new UserError('That account is not a bot. Anti-raid only handles bot accounts.');
      const added = allowBot(guild.id, botId, member.id);
      if (!added) throw new UserError('That bot is already on the trusted list.');
      await logEvent(guild, {
        type: 'info',
        title: 'Configuration Changed',
        blocks: [
          kvBlock([
            ['Setting', 'Trusted bot added'],
            ['Bot', `${escapeText(user.username, 64)} (${botId})`],
            ['Changed By', userLine(member.user)],
          ]),
        ],
      });
      await ctx.reply(statusCard(guild));
      return;
    }

    if (action === 'remove' || action === 'unallow') {
      const botId = String(arg1 || '').replace(/[^0-9]/g, '');
      if (!botId) {
        throw new UserError('Provide a valid bot user ID.\n\n**Usage**\n`.antiraid remove <bot-id>`');
      }
      const removed = removeAllowedBot(guild.id, botId);
      if (!removed) throw new UserError('That bot is not on the trusted list.');
      await logEvent(guild, {
        type: 'info',
        title: 'Configuration Changed',
        blocks: [
          kvBlock([
            ['Setting', 'Trusted bot removed'],
            ['Bot ID', `\`${botId}\``],
            ['Changed By', userLine(member.user)],
          ]),
        ],
      });
      await ctx.reply(statusCard(guild));
      return;
    }

    if (action === 'list') {
      const allowed = listAllowedBots(guild.id);
      await ctx.reply(
        card({
          type: 'info',
          title: 'Docke Trusted Bots',
          icon: 'info',
          iconGuild: guild?.id,
          body: allowed.length
            ? allowed.map(row => `- <@${row.bot_id}> \`${row.bot_id}\``).join('\n')
            : 'No trusted bots are configured for this server.',
          timestamp: true,
        }),
      );
      return;
    }

    if (action === 'limit' || action === 'threshold') {
      const value = parseCount(arg1, { min: 3, max: 100 });
      if (!value) {
        throw new UserError('Provide a join threshold between **3** and **100** per minute.\n\n**Usage**\n`.antiraid limit <n>`');
      }
      setJoinRateLimit(guild.id, value);
      await ctx.reply(statusCard(guild));
      return;
    }

    if (action === 'endraid' || action === 'stopraid') {
      await restoreRaidMode(guild);
      await ctx.reply(statusCard(guild));
      return;
    }

    throw new UserError(
      'Use `.antiraid status`, `.antiraid on`, `.antiraid off`, `.antiraid allow <bot-id>`, `.antiraid remove <bot-id>`, `.antiraid list`, `.antiraid limit <n>` or `.antiraid endraid`.',
    );
  },
};
