'use strict';

const roleCommand = require('./role');

module.exports = {
  name: 'unrole',
  category: 'Roles',
  description: 'Remove a permitted role from a member.',
  usage: '.unrole @user @role',
  permissions: ['ManageRoles'],
  botPermissions: ['ManageRoles'],
  cooldown: 2,
  async execute(ctx) {
    await roleCommand._run(ctx, 'remove');
  },
};
