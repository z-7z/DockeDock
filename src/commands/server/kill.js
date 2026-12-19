'use strict';

const { PermissionFlagsBits } = require('discord.js');
const { hasPermission } = require('../../utils/discord');
const { UserError } = require('../../utils/errors');
const { startCleanup } = require('../../systems/cleanup');

module.exports = {
  name: 'kill',
  category: 'Server Management',
  description: 'Administrator-only server cleanup for rooms, categories, roles, emojis and stickers.',
  usage: '.kill',
  cooldown: 5,
  async execute(ctx) {
    if (String(ctx.args?.[0] || '').toLowerCase() === 'banall') {
      throw new UserError('`.kill banall` has been removed. Use `.kill` for controlled server cleanup.');
    }
    if (!hasPermission(ctx.member, PermissionFlagsBits.Administrator)) {
      throw new UserError('You need the **Administrator** permission to use `.kill`.');
    }
    // Per-resource permissions (Manage Channels, Manage Roles, Manage
    // Expressions) are validated inside the cleanup flow so administrators can
    // still clean up whichever category the bot is allowed to manage.
    await startCleanup(ctx);
  },
};
