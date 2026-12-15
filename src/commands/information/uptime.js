'use strict';

const { card, kvLines } = require('../../utils/ui');
const { formatUptime } = require('../../utils/time');

module.exports = {
  name: 'uptime',
  category: 'Information',
  description: 'Show how long DockeDock has been online.',
  usage: '.uptime',
  cooldown: 2,
  async execute(ctx) {
    const uptime = formatUptime(ctx.client.uptime || 0);
    await ctx.reply(
      card({
        type: 'info',
        title: 'Docke Uptime',
        icon: 'clock',
        iconGuild: ctx.guild?.id,
        body: kvLines([
          ['Online For', uptime],
          ['Process Started', `<t:${Math.floor((Date.now() - (ctx.client.uptime || 0)) / 1000)}:f>`],
        ]),
        timestamp: true,
      }),
    );
  },
};
