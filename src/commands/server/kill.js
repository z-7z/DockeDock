'use strict';

const { startCleanup } = require('../../systems/cleanup');

module.exports = {
  name: 'kill',
  category: 'Server Management',
  description: 'Controlled server cleanup for rooms, categories, roles, emojis and stickers.',
  usage: '.kill',
  permissions: ['Administrator'],
  cooldown: 5,
  async execute(ctx) {
    // Per-resource permissions (Manage Channels, Manage Roles, Manage
    // Expressions) are validated inside the cleanup flow so administrators can
    // still clean up whichever category the bot is allowed to manage.
    await startCleanup(ctx);
  },
};
