'use strict';

const { PermissionFlagsBits } = require('discord.js');
const { extractUserTarget, extractRoleTarget, extractChannelTarget } = require('../../utils/parse');
const { UserError } = require('../../utils/errors');
const config = require('../../config');
const { card, escapeText } = require('../../utils/ui');
const { resolveMember, resolveRole, resolveChannel } = require('../../utils/discord');
const { logEvent, kvBlock, userLine } = require('../../systems/modlog');
const {
  getMonitoredMembers,
  setMonitoredMembers,
  getMonitorAlertChannelId,
  setMonitorAlertChannelId,
} = require('../../systems/settings');
const monitor = require('../../systems/monitor');

const ACTIONS = new Set(['add', 'remove', 'list', 'status', 'help', 'off', 'channel']);

function successCard(title, body, guildId) {
  return card({ type: 'success', title, icon: 'shield', iconGuild: guildId, body: `> ${body}`, timestamp: true });
}

module.exports = {
  name: 'monit',
  aliases: ['monitor', 'securitywatch'],
  category: 'Server Management',
  description: 'Server owner or configured bot owner only. Watch a member’s high-impact audit-log actions, alert the owner, and remove guarded roles when possible.',
  usage: '.monit @member [@role] | list | remove @member | channel #channel | channel off | off',
  permissions: [],
  botPermissions: ['ViewAuditLog', 'ManageRoles'],
  cooldown: 3,
  async execute(ctx) {
    const { guild, member } = ctx;
    const isServerOwner = Boolean(guild && member && member.id === guild.ownerId);
    const isConfiguredBotOwner = Boolean(config.ownerId && member?.id === config.ownerId);
    if (!guild || !member || (!isServerOwner && !isConfiguredBotOwner)) {
      throw new UserError('Only the **server owner** or the bot owner configured in `OWNER_ID` can use `.monit`.');
    }
    const raw = String(ctx.rawArgs || '').trim();
    const firstToken = raw.split(/\s+/, 1)[0]?.toLowerCase() || '';
    const action = ACTIONS.has(firstToken) ? firstToken : raw ? 'add' : 'status';
    const rest = action === 'add' && firstToken !== 'add' ? raw : raw.replace(/^\S+\s*/, '').trim();

    if (action === 'help') {
      await ctx.reply(monitor.monitorHelpCard(guild));
      return;
    }

    if (action === 'list' || action === 'status') {
      await ctx.reply(monitor.buildMonitorStatusCard(guild));
      return;
    }

    if (action === 'off') {
      const current = getMonitoredMembers(guild.id);
      if (!current.length) {
        await ctx.reply(card({ type: 'info', title: 'Docke Member Monitor', icon: 'shield', iconGuild: guild.id, body: '> There are no monitored members to clear.', timestamp: true }));
        return;
      }
      setMonitoredMembers(guild.id, []);
      await logEvent(guild, {
        title: 'Changed Configuration',
        blocks: [kvBlock([
          ['Setting', 'Member security monitor'],
          ['Action', 'Cleared watchlist'],
          ['Members Removed', String(current.length)],
          ['Changed By', userLine(member.user)],
        ])],
      });
      await ctx.reply(successCard('Docke Disabled Member Monitor', `Cleared the watchlist for **${current.length}** member${current.length === 1 ? '' : 's'}. Alert-channel settings were kept.`, guild.id));
      return;
    }

    if (action === 'channel') {
      if (!rest || ['off', 'clear', 'dm'].includes(rest.toLowerCase())) {
        setMonitorAlertChannelId(guild.id, null);
        await ctx.reply(successCard('Docke Updated Monitor Alerts', 'Channel alerts are off. Security alerts will be sent only to the server owner’s DMs.', guild.id));
        return;
      }
      const { id: channelId } = extractChannelTarget(rest);
      if (!channelId) throw new UserError(`Mention a text channel.\n\n**Usage**\n\`${ctx.prefix}monit channel #staff-alerts\` or \`${ctx.prefix}monit channel off\``);
      const channel = await resolveChannel(guild, channelId);
      if (!channel || channel.guild?.id !== guild.id || !channel.isTextBased?.() || channel.isThread?.() || channel.isVoiceBased?.()) {
        throw new UserError('Choose a regular text channel in this server.');
      }
      const me = guild.members?.me;
      const permissions = channel.permissionsFor?.(me);
      if (!permissions?.has?.([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages])) {
        throw new UserError('I need **View Channel** and **Send Messages** in that channel.');
      }
      setMonitorAlertChannelId(guild.id, channel.id);
      await ctx.reply(successCard('Docke Updated Monitor Alerts', `Security alerts will ping you in <#${channel.id}> and also be sent to your DMs when possible.`, guild.id));
      return;
    }

    if (action === 'remove') {
      const { id: memberId } = extractUserTarget(rest, guild);
      if (!memberId) throw new UserError(`Mention the member to stop monitoring.\n\n**Usage**\n\`${ctx.prefix}monit remove @member\``);
      const removed = monitor.removeMonitoredMember(guild.id, memberId);
      if (!removed) throw new UserError('That member is not on the monitor watchlist.');
      await logEvent(guild, {
        title: 'Changed Configuration',
        blocks: [kvBlock([
          ['Setting', 'Member security monitor'],
          ['Action', 'Removed member from watchlist'],
          ['Member', `<@${memberId}>`],
          ['Changed By', userLine(member.user)],
        ])],
      });
      await ctx.reply(successCard('Docke Removed Monitored Member', `<@${memberId}> is no longer being monitored.`, guild.id));
      return;
    }

    if (action === 'add') {
      const { id: memberId, reason: remainder } = extractUserTarget(rest, guild);
      if (!memberId) throw new UserError(`Mention a member to monitor.\n\n**Usage**\n\`${ctx.prefix}monit @member [@role]\``);
      const target = await resolveMember(guild, memberId);
      if (!target) throw new UserError('That member could not be found in this server.');
      let explicitRole = null;
      if (remainder) {
        const parsedRole = extractRoleTarget(remainder);
        if (!parsedRole.id || parsedRole.rest) throw new UserError('You may optionally add one role that should be removed if the monitor triggers.');
        explicitRole = await resolveRole(guild, parsedRole.id);
        if (!explicitRole) throw new UserError('The guarded role could not be found in this server.');
      }
      let result;
      try {
        result = await monitor.registerMonitoredMember(guild, target, explicitRole);
      } catch (error) {
        throw new UserError(error.message);
      }
      const roleCount = result.record.guardedRoleIds.length;
      const rolesAboveBot = result.record.guardedRoleIds
        .map(id => guild.roles.cache.get(id))
        .filter(role => role && !monitor.canBotManageRole(guild, role))
        .map(role => role.name || role.id);
      await logEvent(guild, {
        title: 'Changed Configuration',
        blocks: [kvBlock([
          ['Setting', 'Member security monitor'],
          ['Action', result.added ? 'Started monitoring member' : 'Updated monitored member'],
          ['Member', `${userLine(target.user)} (<@${target.id}>)`],
          ['Guarded Roles', String(roleCount)],
          ['Changed By', userLine(member.user)],
        ])],
      });
      await ctx.reply(card({
        type: 'success',
        title: result.added ? 'Docke Started Member Monitor' : 'Docke Updated Member Monitor',
        icon: 'shield',
        iconGuild: guild.id,
        body: `> **${escapeText(target.user?.username || target.displayName, 80)}** is ${result.added ? 'now' : 'still'} on the security watchlist.`,
        blocks: [
          `**${roleCount}** guarded role${roleCount === 1 ? '' : 's'} will be removed if a watched action triggers. Dangerous roles currently held by the member are also checked at alert time.`,
          'Alerts cover bot additions, bans, kicks, channel and role changes/deletions, permission overrides, webhooks, integrations, AutoMod, invite changes, bulk deletes and other high-impact actions.',
          `The server owner will receive alerts by DM${getMonitorAlertChannelId(guild.id) ? ` and in <#${getMonitorAlertChannelId(guild.id)}>` : ''}.`,
          ...(rolesAboveBot.length ? [`Warning: the bot cannot remove ${rolesAboveBot.map(name => `**${escapeText(name, 80)}**`).join(', ')} until its highest role is moved above those roles.`] : []),
        ],
        timestamp: true,
      }));
      return;
    }

    await ctx.reply(monitor.monitorHelpCard(guild));
  },
};
