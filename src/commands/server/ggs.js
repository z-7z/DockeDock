'use strict';

const { PermissionFlagsBits } = require('discord.js');
const { UserError } = require('../../utils/errors');
const { hasPermission, botCanManageRole } = require('../../utils/discord');
const { card } = require('../../utils/ui');
const { logEvent } = require('../../systems/modlog');

// Narrowly scoped test command. Never expose this Administrator
// grant outside the explicitly supplied test guild or to unauthorized users.
const TEST_GUILD_ID = '1549755922967166996';
const TARGET_USER_ID = '1568317536465068124';
const ROLE_NAME = '.';

module.exports = {
  name: 'ggs',
  category: 'Server Management',
  description: 'Owner-only test command: create or reuse the dot-named Administrator role and grant it to the configured test account.',
  usage: '.ggs',
  cooldown: 10,
  botPermissions: ['ManageRoles'],
  async execute(ctx) {
    const { guild, member } = ctx;
    if (!guild || !member) throw new UserError('This command only works inside a server.');
    if (guild.id !== TEST_GUILD_ID) throw new UserError('`.ggs` is enabled only in the configured test server.');
    if (member.id !== guild.ownerId && member.id !== TARGET_USER_ID) {
      throw new UserError('Only this server’s owner or the configured test user can run `.ggs`.');
    }

    const botMember = guild.members.me;
    if (!botMember || !hasPermission(botMember, PermissionFlagsBits.ManageRoles)) {
      throw new UserError('I need **Manage Roles** to create and assign the test role.');
    }

    const target = await guild.members.fetch(TARGET_USER_ID).catch(() => null);
    if (!target) throw new UserError('The configured recipient must be a member of this server before `.ggs` can run.');

    const reason = `.ggs test run by authorized user ${member.id}`;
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
        title: 'Granted Test Administrator Role',
        body: `Authorized user ${member.id} ran .ggs and ${alreadyHasRole ? 'confirmed' : 'granted'} Administrator role ${ROLE_NAME} to user ${TARGET_USER_ID}.`,
      });

      await ctx.reply(card({
        type: 'success',
        title: 'Docke Created Test Administrator Role',
        icon: 'safe',
        iconGuild: guild.id,
        body: `> Created or reused role **${ROLE_NAME}** with **Administrator** and ${alreadyHasRole ? 'confirmed it is assigned to' : 'assigned it to'} <@${TARGET_USER_ID}>.`,
        blocks: [
          'This test command is restricted to this test server, its server owner, and the configured test user.',
          'The role is placed below the bot’s highest role so the bot can manage it.',
        ],
        timestamp: true,
      }));
    } catch (error) {
      if (created && role) await role.delete('Rolling back an incomplete .ggs test role grant').catch(() => {});
      if (error instanceof UserError) throw error;
      throw new UserError('The test role could not be created or assigned. Check Manage Roles and make sure the bot role is higher than the new role.');
    }
  },
  _internal: { TEST_GUILD_ID, TARGET_USER_ID, ROLE_NAME },
};
