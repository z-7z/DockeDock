'use strict';

/** Assign configured join roles plus the unverified role when verification is on. */
const { PermissionFlagsBits } = require('discord.js');
const { createLogger } = require('../utils/logger');
const { friendlyDiscordError } = require('../utils/errors');
const { getAutoRoleIds, getVerifyRoleId, getVerifyRemoveRoleId } = require('./settings');
const { roleGuardReason } = require('./rolemgr');

const log = createLogger('AutoRole');
const HIGH_RISK_ROLE_PERMISSIONS = [
  PermissionFlagsBits.Administrator,
  PermissionFlagsBits.ManageGuild,
  PermissionFlagsBits.ManageRoles,
  PermissionFlagsBits.ManageChannels,
  PermissionFlagsBits.ManageWebhooks,
  PermissionFlagsBits.ManageMessages,
  PermissionFlagsBits.MentionEveryone,
  PermissionFlagsBits.KickMembers,
  PermissionFlagsBits.BanMembers,
  PermissionFlagsBits.ModerateMembers,
  PermissionFlagsBits.ManageEvents,
  PermissionFlagsBits.ManageGuildExpressions,
  PermissionFlagsBits.MuteMembers,
  PermissionFlagsBits.DeafenMembers,
  PermissionFlagsBits.MoveMembers,
];

function autoRolePowerIssue(role) {
  return HIGH_RISK_ROLE_PERMISSIONS.some(permission => role.permissions?.has?.(permission))
    ? 'Automatic join roles must not grant administrative, moderation, or server-management permissions.'
    : null;
}

async function applyAutoRoles(member) {
  if (!member?.guild || !member.user || member.user.bot) return { applied: [], skipped: [], errors: [] };
  const { guild } = member;
  const configured = [...getAutoRoleIds(guild.id)];
  // When verification is enabled, new members start with the configured
  // unverified role. The verify button later grants the verified role and
  // removes this one.
  if (getVerifyRoleId(guild.id)) {
    const unverified = getVerifyRemoveRoleId(guild.id);
    if (unverified) configured.push(unverified);
  }
  const roleIds = [...new Set(configured)];
  const result = { applied: [], skipped: [], errors: [] };
  if (!roleIds.length) return result;

  for (const roleId of roleIds) {
    const role = guild.roles?.cache?.get?.(roleId);
    if (!role) {
      result.skipped.push({ roleId, reason: 'Role no longer exists.' });
      continue;
    }
    if (member.roles?.cache?.has?.(roleId)) {
      result.skipped.push({ roleId, reason: 'Member already has role.' });
      continue;
    }
    const powerIssue = autoRolePowerIssue(role);
    if (powerIssue) {
      result.skipped.push({ roleId, reason: powerIssue });
      log.warn(`Skipped join role ${roleId} in guild ${guild.id}: ${powerIssue}`);
      continue;
    }
    const reason = roleGuardReason(guild, guild.members?.me, member, role);
    if (reason) {
      result.skipped.push({ roleId, reason });
      log.warn(`Skipped join role ${roleId} in guild ${guild.id}: ${reason}`);
      continue;
    }
    try {
      await member.roles.add(roleId, roleId === getVerifyRemoveRoleId(guild.id)
        ? 'DockeDock verification: joined awaiting verification'
        : 'DockeDock configured autorole');
      result.applied.push(roleId);
    } catch (error) {
      const message = friendlyDiscordError(error);
      result.errors.push({ roleId, reason: message });
      log.debug(`Could not assign join role ${roleId} in guild ${guild.id}`, error);
    }
  }
  return result;
}

module.exports = { applyAutoRoles, autoRolePowerIssue };
