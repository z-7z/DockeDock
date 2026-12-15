'use strict';

const { extractUserTarget, extractRoleTarget } = require('../../utils/parse');
const { UserError, friendlyDiscordError } = require('../../utils/errors');
const { card, kvLines, escapeText } = require('../../utils/ui');
const { resolveMember, resolveRole, hasPermission } = require('../../utils/discord');
const { roleGuardReason, applyRoleChange } = require('../../systems/rolemgr');
const { PermissionFlagsBits } = require('discord.js');

async function run(ctx, action) {
  const { guild, member, rawArgs } = ctx;
  const { id: userId, reason: afterUser } = extractUserTarget(rawArgs, guild);
  if (!userId) {
    throw new UserError(`Mention a member and a role.\n\n**Usage**\n\`${ctx.prefix}${action === 'add' ? 'role' : 'unrole'} @user @role\``);
  }
  const { id: roleId } = extractRoleTarget(afterUser);
  if (!roleId) {
    throw new UserError(`Mention a role or provide its ID after the member.\n\n**Usage**\n\`${ctx.prefix}${action === 'add' ? 'role' : 'unrole'} @user @role\``);
  }

  if (member.id !== guild.ownerId && !hasPermission(member, PermissionFlagsBits.ManageRoles)) {
    throw new UserError('You need the **Manage Roles** permission.');
  }

  const target = await resolveMember(guild, userId);
  if (!target) throw new UserError('That member could not be found in this server.');
  const role = await resolveRole(guild, roleId);
  if (!role) throw new UserError('That role could not be found in this server.');

  const guard = roleGuardReason(guild, member, target, role);
  if (guard) throw new UserError(guard);

  try {
    await applyRoleChange(guild, member, target, role, action, action === 'add' ? '.role' : '.unrole');
  } catch (error) {
    if (error instanceof UserError) throw error;
    throw new UserError(`The role change failed: ${friendlyDiscordError(error)}`);
  }

  const refreshed = (await resolveMember(guild, userId)) || target;
  await ctx.reply(
    card({
      type: 'success',
      title: action === 'add' ? 'Docke Added Role' : 'Docke Removed Role',
      icon: 'user',
      iconGuild: guild?.id,
      blocks: [
        kvLines([
          ['Member', `${escapeText(target.user.username, 64)} (${target.id})`],
          ['Role', `${escapeText(role.name, 80)} (${role.id})`],
          ['Action', action === 'add' ? 'Role assigned' : 'Role removed'],
          ['Member Role Count', `${refreshed.roles.cache.size}`],
        ]),
      ],
      timestamp: true,
    }),
  );
}

module.exports = {
  name: 'role',
  category: 'Roles',
  description: 'Assign a permitted role to a member.',
  usage: '.role @user @role',
  permissions: ['ManageRoles'],
  botPermissions: ['ManageRoles'],
  cooldown: 2,
  async execute(ctx) {
    await run(ctx, 'add');
  },
  _run: run,
};
