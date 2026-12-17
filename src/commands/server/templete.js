'use strict';

const { UserError } = require('../../utils/errors');
const { isAuthorized, buildTemplatePanelCard } = require('../../systems/templateBuilder');

module.exports = {
  name: 'templete',
  aliases: ['template', 'servertemplate'],
  category: 'Server Management',
  description: 'Owner-only Gemini server template builder. Generate a preview, choose channels/roles/both, then explicitly install.',
  usage: '.templete [panel|status]',
  cooldown: 5,
  async execute(ctx) {
    const { guild, member } = ctx;
    if (!guild || !member || !isAuthorized(ctx, guild)) {
      throw new UserError('`.templete` is limited to the server owner or the bot owner configured in `OWNER_ID`.');
    }
    const action = String(ctx.args?.[0] || '').toLowerCase();
    if (!['', 'panel', 'status'].includes(action)) {
      throw new UserError(`Unknown option.\n\n**Usage**\n\`${ctx.prefix}templete\` opens the Components V2 panel.`);
    }
    await ctx.reply(buildTemplatePanelCard(guild));
  },
};
