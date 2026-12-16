'use strict';

/** Self-service verification button system. */
const { PermissionFlagsBits } = require('discord.js');
const { createLogger } = require('../utils/logger');
const { UserError, friendlyDiscordError } = require('../utils/errors');
const { card, escapeText, kvLines, actionRow, button, payloadFromCard } = require('../utils/ui');
const { ackComponent, sendEphemeral } = require('../utils/interact');
const { resolveRole } = require('../utils/discord');
const { registerNamespace } = require('./interactions');
const { roleGuardReason } = require('./rolemgr');
const {
  getVerifyRoleId,
  setVerifyRoleId,
  getVerifyRemoveRoleId,
  setVerifyRemoveRoleId,
  getVerifyChannelId,
  setVerifyChannelId,
  getVerifyMessageId,
  setVerifyMessageId,
} = require('./settings');

const log = createLogger('Verify');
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

function rolePowerIssue(role) {
  if (HIGH_RISK_ROLE_PERMISSIONS.some(permission => role.permissions?.has?.(permission))) {
    return 'Verification roles must not grant administrative, moderation, or server-management permissions.';
  }
  return null;
}

function roleLabel(guild, roleId) {
  if (!roleId) return 'Not configured';
  const role = guild?.roles?.cache?.get?.(roleId);
  return role ? `${escapeText(role.name, 80)} (<@&${role.id}>)` : `Missing role (\`${roleId}\`)`;
}

function buildVerifyPanel(guild) {
  const verifyRoleId = getVerifyRoleId(guild.id);
  const role = verifyRoleId ? guild.roles?.cache?.get?.(verifyRoleId) : null;
  return card({
    type: 'info',
    title: 'Docke Verification',
    icon: 'safe',
    iconGuild: guild.id,
    body: role
      ? `> Press the button below to verify and receive **${escapeText(role.name, 80)}**.`
      : '> Verification is not configured yet. Ask a server administrator to finish setup.',
    blocks: role ? [] : ['-# Administrators can configure this panel with `.verify setup @role`.'],
    rows: [actionRow(button({ id: `verify:go:${guild.id}`, label: 'Verify Me', disabled: !role }))],
    timestamp: true,
  });
}

function buildVerifyStatusCard(guild) {
  const verifyId = getVerifyRoleId(guild.id);
  const removeId = getVerifyRemoveRoleId(guild.id);
  const channelId = getVerifyChannelId(guild.id);
  const messageId = getVerifyMessageId(guild.id);
  return card({
    type: 'info',
    title: 'Docke Verification',
    icon: 'safe',
    iconGuild: guild.id,
    body: '> Configure a one-click member verification panel.',
    blocks: [kvLines([
      ['Verified Role', roleLabel(guild, verifyId)],
      ['Role Removed on Verify', roleLabel(guild, removeId)],
      ['Panel Channel', channelId ? `<#${channelId}>` : 'Not posted'],
      ['Panel Message', messageId ? `\`${messageId}\`` : 'Not posted'],
      ['Setup', '`.verify setup @verified-role [@unverified-role]`'],
      ['Panel', '`.verify panel [#channel]`'],
      ['Disable', '`.verify off`'],
    ])],
    timestamp: true,
  });
}

function botCanManageRole(guild, role, targetMember = null) {
  if (!role) return 'That role no longer exists.';
  if (role.id === guild.id) return 'The @everyone role cannot be used for verification.';
  if (role.managed) return 'Managed or integration roles cannot be used for verification.';
  const powerIssue = rolePowerIssue(role);
  if (powerIssue) return powerIssue;
  const me = guild.members?.me;
  if (!me?.permissions?.has?.(PermissionFlagsBits.ManageRoles)) return 'I need **Manage Roles** to use verification roles.';
  const highest = me.roles?.highest;
  if (highest && typeof highest.comparePositionTo === 'function' && highest.comparePositionTo(role) <= 0) {
    return 'That role is at or above my highest role.';
  }
  if (targetMember && targetMember.id !== me.id) return roleGuardReason(guild, me, targetMember, role);
  // Reuse the shared role guard for managed-role and privilege checks without
  // comparing the bot against itself as the target member.
  const syntheticTarget = { roles: { highest: { comparePositionTo: () => -1 } } };
  return roleGuardReason(guild, me, syntheticTarget, role);
}

async function handleVerifyButton(interaction, parts) {
  const guild = interaction.guild;
  const member = interaction.member;
  const requestedGuild = parts?.rest?.[0];
  await ackComponent(interaction);
  const replyError = async message => sendEphemeral(
    interaction,
    card({ type: 'error', title: 'Docke Verification', body: `> ${message}`, timestamp: true }),
  );
  if (!guild || !member || requestedGuild !== guild.id) {
    await replyError('This verification button is invalid or belongs to another server.');
    return;
  }
  const verifyId = getVerifyRoleId(guild.id);
  if (!verifyId) {
    await replyError('Verification is not set up yet. Please contact a server administrator.');
    return;
  }
  const verifyRole = guild.roles?.cache?.get?.(verifyId) || await resolveRole(guild, verifyId);
  const removeId = getVerifyRemoveRoleId(guild.id);
  const removeRole = removeId ? (guild.roles?.cache?.get?.(removeId) || await resolveRole(guild, removeId)) : null;
  const verifyIssue = botCanManageRole(guild, verifyRole, member);
  const removeIssue = removeId && !removeRole ? 'The configured unverified role no longer exists.' : (removeRole ? botCanManageRole(guild, removeRole, member) : null);
  if (verifyIssue || removeIssue) {
    await replyError(verifyIssue || removeIssue);
    return;
  }
  const hasVerified = member.roles?.cache?.has?.(verifyRole.id) || false;
  try {
    if (!hasVerified) await member.roles.add(verifyRole.id, 'DockeDock verification button');
    if (removeRole && member.roles?.cache?.has?.(removeRole.id)) {
      await member.roles.remove(removeRole.id, 'DockeDock verification completed');
    }
    await sendEphemeral(
      interaction,
      card({
        type: hasVerified ? 'info' : 'success',
        title: hasVerified ? 'Docke Already Verified' : 'Docke Verified Member',
        icon: 'safe',
        iconGuild: guild.id,
        body: hasVerified
          ? `> You already have **${escapeText(verifyRole.name, 80)}**.`
          : `> You are verified and now have **${escapeText(verifyRole.name, 80)}**.`,
        timestamp: true,
      }),
    );
  } catch (error) {
    log.debug('Verification role update failed', error);
    await replyError(`Your roles could not be updated: ${friendlyDiscordError(error)}`);
  }
}

registerNamespace('verify', { button: handleVerifyButton });

async function postVerifyPanel(guild, channel) {
  const payload = payloadFromCard(buildVerifyPanel(guild));
  const message = await channel.send(payload);
  setVerifyChannelId(guild.id, channel.id);
  setVerifyMessageId(guild.id, message.id);
  return message;
}

module.exports = {
  buildVerifyPanel,
  buildVerifyStatusCard,
  rolePowerIssue,
  botCanManageRole,
  postVerifyPanel,
  _internal: { handleVerifyButton },
};
