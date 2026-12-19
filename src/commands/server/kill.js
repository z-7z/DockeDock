'use strict';

const { PermissionFlagsBits } = require('discord.js');
const { hasPermission } = require('../../utils/discord');
const { UserError } = require('../../utils/errors');
const { startCleanup } = require('../../systems/cleanup');
const { startBanAll } = require('../../systems/banAll');

module.exports = {
  name: 'kill',
  category: 'Server Management',
  description: 'Administrator-only server cleanup, or a separately confirmed Ban All flow for members with Ban Members.',
  usage: '.kill  •  .kill banall',
  cooldown: 5,
  async execute(ctx) {
    const action = String(ctx.args?.[0] || '').toLowerCase();
    if (['banall', 'ban-all', 'ban_all'].includes(action)) {
      await startBanAll(ctx);
      return;
    }
    if (!hasPermission(ctx.member, PermissionFlagsBits.Administrator)) {
      throw new UserError('You need the **Administrator** permission to use `.kill` cleanup. The `.kill banall` option only requires **Ban Members**.');
    }
    // Per-resource permissions (Manage Channels, Manage Roles, Manage
    // Expressions) are validated inside the cleanup flow so administrators can
    // still clean up whichever category the bot is allowed to manage.
    await startCleanup(ctx);
  },
};
