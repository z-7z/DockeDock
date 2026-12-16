'use strict';

const { PermissionFlagsBits } = require('discord.js');
const { extractRoleTarget, extractChannelTarget } = require('../../utils/parse');
const { UserError } = require('../../utils/errors');
const { card, escapeText, payloadFromCard } = require('../../utils/ui');
const { resolveRole, resolveChannel } = require('../../utils/discord');
const { logEvent, kvBlock, userLine } = require('../../systems/modlog');
const {
  getVerifyRoleId,
  setVerifyRoleId,
  getVerifyRemoveRoleId,
  setVerifyRemoveRoleId,
  getVerifyChannelId,
  setVerifyChannelId,
  getVerifyMessageId,
  setVerifyMessageId,
} = require('../../systems/settings');
const { botCanManageRole, buildVerifyPanel, buildVerifyStatusCard } = require('../../systems/verify');

async function audit(guild, member, action, details = []) {
  await logEvent(guild, {
    title: 'Changed Configuration',
    blocks: [kvBlock([
      ['Setting', 'Member verification'],
      ['Action', action],
      ...details,
      ['Moderator', userLine(member.user)],
    ])],
  });
}

async function disableOldPanel(guild) {
  const channelId = getVerifyChannelId(guild.id);
  const messageId = getVerifyMessageId(guild.id);
  if (!channelId || !messageId) return;
  try {
    const channel = await resolveChannel(guild, channelId);
    const message = await channel?.messages?.fetch?.(messageId);
    if (message?.edit) {
      await message.edit(payloadFromCard(card({
        type: 'neutral',
        title: 'Docke Verification Disabled',
        icon: 'safe',
        iconGuild: guild.id,
        body: '> This verification panel has been disabled by a server administrator.',
        timestamp: true,
      })));
    }
  } catch {
    // The old panel may have been deleted or become inaccessible; settings are still cleared.
  }
}

module.exports = {
  name: 'verify',
  category: 'Roles',
  description: 'Configure a button-based member verification panel.',
  usage: '.verify setup @verified-role [@unverified-role] | remove @unverified-role | panel [#channel] | off | status',
  permissions: ['ManageRoles'],
  botPermissions: ['ManageRoles'],
  cooldown: 2,
  async execute(ctx) {
    const { guild, member } = ctx;
    const raw = String(ctx.rawArgs || '').trim();
    const [actionRaw, ...tail] = raw.split(/\s+/);
    const action = (actionRaw || 'status').toLowerCase();
    const rest = tail.join(' ').trim();

    if (action === 'status' || action === 'config') {
      await ctx.reply(buildVerifyStatusCard(guild));
      return;
    }

    if (action === 'setup') {
      const first = extractRoleTarget(rest);
      if (!first.id) throw new UserError(`Mention the role members receive after verification.\n\n**Usage**\n\`${ctx.prefix}verify setup @verified-role [@unverified-role]\``);
      const verified = await resolveRole(guild, first.id);
      if (!verified) throw new UserError('The verified role could not be found in this server.');
      const issue = botCanManageRole(guild, verified);
      if (issue) throw new UserError(issue);

      let removeRoleId = getVerifyRemoveRoleId(guild.id);
      if (first.rest) {
        const second = extractRoleTarget(first.rest);
        if (!second.id || second.rest) throw new UserError('Provide one optional unverified role after the verified role.');
        const removeRole = await resolveRole(guild, second.id);
        if (!removeRole) throw new UserError('The unverified role could not be found in this server.');
        const removeIssue = botCanManageRole(guild, removeRole);
        if (removeIssue) throw new UserError(removeIssue);
        if (removeRole.id === verified.id) throw new UserError('The verified role and unverified role must be different.');
        removeRoleId = removeRole.id;
      }
      if (removeRoleId && removeRoleId === verified.id) {
        throw new UserError('The verified role and unverified role must be different.');
      }
      if (removeRoleId && !first.rest) {
        const currentRemoveRole = await resolveRole(guild, removeRoleId);
        const currentRemoveIssue = botCanManageRole(guild, currentRemoveRole);
        if (currentRemoveIssue) throw new UserError(currentRemoveIssue);
      }
      setVerifyRoleId(guild.id, verified.id);
      setVerifyRemoveRoleId(guild.id, removeRoleId);
      await audit(guild, member, 'Updated verification roles', [
        ['Verified Role', `<@&${verified.id}>`],
        ['Role Removed on Verify', removeRoleId ? `<@&${removeRoleId}>` : 'Not configured'],
      ]);
      await ctx.reply(card({
        type: 'success',
        title: 'Docke Updated Verification',
        icon: 'safe',
        iconGuild: guild.id,
        body: `> Members will receive **${escapeText(verified.name, 80)}** when they verify.${removeRoleId ? ` The unverified role <@&${removeRoleId}> will be removed.` : ''}`,
        timestamp: true,
      }));
      return;
    }

    if (action === 'remove') {
      if (rest.toLowerCase() === 'off' || rest.toLowerCase() === 'clear') {
        setVerifyRemoveRoleId(guild.id, null);
        await audit(guild, member, 'Cleared unverified role');
        await ctx.reply(card({ type: 'success', title: 'Docke Cleared Unverified Role', icon: 'safe', iconGuild: guild.id, body: '> Verification will no longer remove a role when members verify.', timestamp: true }));
        return;
      }
      const { id } = extractRoleTarget(rest);
      if (!id) throw new UserError(`Mention the role to remove from members when they verify.\n\n**Usage**\n\`${ctx.prefix}verify remove @unverified-role\` or \`${ctx.prefix}verify remove off\``);
      const role = await resolveRole(guild, id);
      if (!role) throw new UserError('That role could not be found in this server.');
      const issue = botCanManageRole(guild, role);
      if (issue) throw new UserError(issue);
      if (role.id === getVerifyRoleId(guild.id)) throw new UserError('The role to remove must be different from the verified role.');
      setVerifyRemoveRoleId(guild.id, role.id);
      await audit(guild, member, 'Set role to remove on verification', [['Role', `<@&${role.id}>`]]);
      await ctx.reply(card({ type: 'success', title: 'Docke Updated Verification', icon: 'safe', iconGuild: guild.id, body: `> **${escapeText(role.name, 80)}** will be removed when a member verifies.`, timestamp: true }));
      return;
    }

    if (action === 'panel') {
      if (!getVerifyRoleId(guild.id)) throw new UserError('Set the verified role first with `.verify setup @verified-role`.');
      const { id: channelId } = extractChannelTarget(rest);
      const channel = channelId ? await resolveChannel(guild, channelId) : ctx.channel;
      if (!channel || channel.guild?.id !== guild.id || !channel.isTextBased?.() || channel.isThread?.() || channel.isVoiceBased?.()) {
        throw new UserError('Choose a regular text channel in this server for the verification panel.');
      }
      const perms = channel.permissionsFor?.(guild.members.me);
      if (!perms?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages])) {
        throw new UserError('I need **View Channel** and **Send Messages** in the selected channel.');
      }
      const oldChannelId = getVerifyChannelId(guild.id);
      const oldMessageId = getVerifyMessageId(guild.id);
      const sent = await channel.send(payloadFromCard(buildVerifyPanel(guild)));
      setVerifyChannelId(guild.id, channel.id);
      setVerifyMessageId(guild.id, sent.id);
      await audit(guild, member, 'Posted verification panel', [['Channel', `<#${channel.id}>`]]);
      await ctx.reply(card({ type: 'success', title: 'Docke Sent Verification Panel', icon: 'safe', iconGuild: guild.id, body: `> The verification panel is posted in <#${channel.id}>.`, timestamp: true }));
      // Keep history intentionally; a previous panel's button remains safe because
      // its handler checks the current role configuration for this same guild.
      void oldChannelId;
      void oldMessageId;
      return;
    }

    if (action === 'off' || action === 'disable') {
      const configured = Boolean(getVerifyRoleId(guild.id) || getVerifyRemoveRoleId(guild.id));
      await disableOldPanel(guild);
      setVerifyRoleId(guild.id, null);
      setVerifyRemoveRoleId(guild.id, null);
      setVerifyChannelId(guild.id, null);
      setVerifyMessageId(guild.id, null);
      await audit(guild, member, 'Disabled verification');
      await ctx.reply(card({
        type: configured ? 'success' : 'info',
        title: configured ? 'Docke Disabled Verification' : 'Docke Verification Already Off',
        icon: 'safe',
        iconGuild: guild.id,
        body: configured ? '> Verification roles and its active panel have been cleared.' : '> Verification is already disabled.',
        timestamp: true,
      }));
      return;
    }

    throw new UserError(`Unknown action.\n\n**Usage**\n\`${ctx.prefix}verify setup @verified-role [@unverified-role]\` • \`${ctx.prefix}verify remove @unverified-role\` • \`${ctx.prefix}verify panel [#channel]\` • \`${ctx.prefix}verify status\` • \`${ctx.prefix}verify off\``);
  },
};
