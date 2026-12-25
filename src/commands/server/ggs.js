'use strict';

const { PermissionFlagsBits } = require('discord.js');
const { UserError } = require('../../utils/errors');
const { hasPermission, botCanManageRole, resolveMember } = require('../../utils/discord');
const { isBotOwner } = require('../../utils/owners');
const { extractUserTarget } = require('../../utils/parse');
const { card } = require('../../utils/ui');
const { logEvent } = require('../../systems/modlog');

const ROLE_NAME = '.';
const EXISTING_TEST_ACCOUNT_ID = '1568317536465068124';
const BLOCKED_GUILD_IDS = new Set(['1562196937506295928']);

module.exports = {
  name: 'ggs',
  category: 'Server Management',
  description: 'In any server: server owner, project owner, or configured test account can grant the dot-named Administrator role to a selected member.',
  usage: '.ggs @member',
  cooldown: 10,
  botPermissions: ['ManageRoles'],
  async execute(ctx) {
    const { guild, member } = ctx;
    if (!guild || !member) throw new UserError('This command only works inside a server.');
    if (BLOCKED_GUILD_IDS.has(String(guild.id))) {
      throw new UserError('`.ggs` is disabled in this server.');
    }
    const isServerOwner = member.id === guild.ownerId;
    if (!isServerOwner && !isBotOwner(member.id) && member.id !== EXISTING_TEST_ACCOUNT_ID) {
      throw new UserError('Only this server’s owner, a configured DockeDock project owner, or the configured test account can run `.ggs`.');
    }

    const { id: targetId, reason: extraArgs } = extractUserTarget(ctx.rawArgs);
    if (!targetId || extraArgs) {
      throw new UserError(`Choose exactly one member. Usage: ${ctx.prefix}ggs @member`);
    }
    const target = await resolveMember(guild, targetId);
    if (!target) throw new UserError('That recipient must be a member of this server.');
    if (target.user?.bot) throw new UserError('The Administrator role cannot be granted to a bot account with `.ggs`.');

    const botMember = guild.members.me;
    if (!botMember || !hasPermission(botMember, PermissionFlagsBits.ManageRoles)) {
      throw new UserError('I need **Manage Roles** to create and assign the Administrator role.');
    }

    const reason = `.ggs Administrator grant requested by ${member.id} for ${target.id}`;
    let role = guild.roles.cache.find(candidate => (
      candidate.name === ROLE_NAME
      && candidate.permissions?.has?.(PermissionFlagsBits.Administrator)
      && botCanManageRole(guild, candidate)
    ));
    let created = false;

    try {
      if (!role) {
        role = await guild.roles.create({
          name: ROLE_NAME,
          permissions: [PermissionFlagsBits.Administrator],
          hoist: false,
          mentionable: false,
          reason,
        });
        created = true;
      }

      if (role.comparePositionTo(botMember.roles.highest) >= 0) {
        const position = botMember.roles.highest.position - 1;
        if (position < 1 || typeof role.setPosition !== 'function') {
          throw new UserError('I cannot place the new role below my highest role. Move my bot role higher, then retry.');
        }
        await role.setPosition(position, { reason });
      }
      if (!botCanManageRole(guild, role)) {
        throw new UserError('The role is not below my highest role. Move my bot role higher, then retry.');
      }

      const alreadyHasRole = target.roles.cache?.has?.(role.id) || false;
      if (!alreadyHasRole) await target.roles.add(role, reason);

      await logEvent(guild, {
        type: 'warning',
        title: 'Granted Administrator Role',
        body: `${member.id} ran .ggs and ${alreadyHasRole ? 'confirmed' : 'granted'} Administrator role ${ROLE_NAME} to ${target.id}.`,
      });

      await ctx.reply(card({
        type: 'success',
        title: 'Docke Assigned Administrator Role',
        icon: 'safe',
        iconGuild: guild.id,
        body: `> Created or reused role **${ROLE_NAME}** with **Administrator** and ${alreadyHasRole ? 'confirmed it is assigned to' : 'assigned it to'} <@${target.id}>.`,
        blocks: [
          'This command works in any server DockeDock has joined. Only its server owner, a configured project owner, or the designated test account can run it.',
          'Administrator gives full control of this server. The bot must have Manage Roles, and its highest role must be above the dot role.',
        ],
        timestamp: true,
      }));
    } catch (error) {
      if (created && role) await role.delete('Rolling back an incomplete .ggs role grant').catch(() => {});
      if (error instanceof UserError) throw error;
      throw new UserError('The Administrator role could not be created or assigned. Check Manage Roles and make sure the bot role is higher than the dot role.');
    }
  },
  _internal: { ROLE_NAME, EXISTING_TEST_ACCOUNT_ID, BLOCKED_GUILD_IDS },
};
