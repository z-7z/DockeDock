'use strict';

const { card, kvLines, escapeText } = require('../../utils/ui');
const { UserError } = require('../../utils/errors');
const { isAutomodeEnabled, setAutomode, getLogChannelId } = require('../../systems/settings');
const { listTrustedInvites } = require('../../utils/db');
const { logEvent, kvBlock, userLine } = require('../../systems/modlog');

function statusCard(guild) {
  const enabled = isAutomodeEnabled(guild.id);
  const trusted = listTrustedInvites(guild.id);
  const logChannel = getLogChannelId(guild.id);
  return card({
    type: enabled ? 'success' : 'neutral',
    title: 'Docke Automode',
    icon: 'gear',
    iconGuild: guild?.id,
    blocks: [
      kvLines([
        ['Automode', enabled ? 'Enabled' : 'Disabled'],
        ['Log Channel', logChannel ? `<#${logChannel}>` : 'Not configured'],
        [
          'Trusted Invites',
          trusted.length ? trusted.map(r => `\`${escapeText(r.code, 40)}\``).join(', ') : 'None',
        ],
      ]),
      '-# When enabled, confirmed Discord server invites are removed. Ordinary URLs and GitHub links are never blocked.',
    ],
    timestamp: true,
  });
}

module.exports = {
  name: 'automode',
  category: 'Protection',
  description: 'Toggle smart Discord invite protection or view its status.',
  usage: '.automode <on|off|status>',
  permissions: ['ManageGuild'],
  cooldown: 2,
  async execute(ctx) {
    const action = (ctx.args[0] || 'status').toLowerCase();
    if (!['on', 'off', 'status'].includes(action)) {
      throw new UserError('Use `.automode on`, `.automode off` or `.automode status`.');
    }
    if (action === 'on' || action === 'off') {
      const enabled = action === 'on';
      setAutomode(ctx.guild.id, enabled);
      await logEvent(ctx.guild, {
        type: 'info',
        title: 'Changed Configuration',
        blocks: [
          kvBlock([
            ['Setting', 'Automode (invite protection)'],
            ['Value', enabled ? 'Enabled' : 'Disabled'],
            ['Changed By', userLine(ctx.member.user)],
          ]),
        ],
      });
    }
    await ctx.reply(statusCard(ctx.guild));
  },
};
