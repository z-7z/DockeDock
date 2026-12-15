'use strict';

const { extractUserTarget } = require('../../utils/parse');
const { UserError } = require('../../utils/errors');
const { resolveMember } = require('../../utils/discord');
const { openRoleManager } = require('../../systems/rolemgr');

module.exports = {
  name: 'mange-r',
  category: 'Roles',
  description: 'Open the interactive role manager for a member.',
  usage: '.mange-r @user',
  aliases: ['manager', 'rolemanager', 'rolepanel'],
  permissions: ['ManageRoles'],
  botPermissions: ['ManageRoles'],
  cooldown: 3,
  async execute(ctx) {
    const { guild, rawArgs } = ctx;
    const { id } = extractUserTarget(rawArgs, guild);
    if (!id) {
      throw new UserError('Mention a member to manage roles for.\n\n**Usage**\n`.mange-r @user`');
    }
    const target = await resolveMember(guild, id);
    if (!target) throw new UserError('That member could not be found in this server.');
    if (target.id === guild.ownerId && ctx.member.id !== guild.ownerId) {
      throw new UserError('Only the server owner can manage roles for the server owner.');
    }
    await openRoleManager(ctx, target);
  },
};
