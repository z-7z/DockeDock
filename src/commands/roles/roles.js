'use strict';

const { PermissionFlagsBits } = require('discord.js');
const { extractRoleTarget, extractChannelTarget } = require('../../utils/parse');
const { UserError } = require('../../utils/errors');
const { card, escapeText, payloadFromCard } = require('../../utils/ui');
const { resolveRole, resolveChannel } = require('../../utils/discord');
const { getSelfRoleIds, setSelfRoleIds } = require('../../systems/settings');
const {
  addSelfRole,
  removeSelfRole,
  buildSelfRoleListCard,
  buildSelfRolePanel,
} = require('../../systems/selfroles');
const { logEvent, kvBlock, userLine } = require('../../systems/modlog');

function resultCard(title, body, guildId) {
  return card({ type: 'success', title, icon: 'user', iconGuild: guildId, body: `> ${body}`, timestamp: true });
}

module.exports = {
  name: 'roles',
  aliases: ['rolemenu', 'selfroles'],
  category: 'Roles',
  description: 'Configure a self-role menu for members.',
  usage: '.roles add @role | remove @role | list | reset | panel [#channel]',
  permissions: ['ManageRoles'],
  botPermissions: ['ManageRoles'],
  cooldown: 2,
  async execute(ctx) {
    const { guild, member } = ctx;
    const raw = String(ctx.rawArgs || '').trim();
    const [actionRaw, ...tail] = raw.split(/\s+/);
    const action = (actionRaw || 'list').toLowerCase();
    const rest = tail.join(' ').trim();

    if (action === 'list' || action === 'status') {
      await ctx.reply(buildSelfRoleListCard(guild));
      return;
    }

    if (action === 'add' || action === 'remove') {
      const { id: roleId } = extractRoleTarget(rest);
      if (!roleId) throw new UserError(`Mention a role or provide its ID.\n\n**Usage**\n\`${ctx.prefix}roles ${action} @role\``);
      const role = await resolveRole(guild, roleId);
      if (!role) throw new UserError('That role could not be found in this server.');
      if (action === 'add') await addSelfRole(guild, role);
      else await removeSelfRole(guild, role.id);
      await logEvent(guild, {
        title: 'Changed Configuration',
        blocks: [kvBlock([
          ['Setting', 'Self-role menu'],
          ['Action', action === 'add' ? 'Added role' : 'Removed role'],
          ['Role', `${escapeText(role.name, 80)} \`${role.id}\``],
          ['Moderator', userLine(member.user)],
        ])],
      });
      await ctx.reply(resultCard(
        action === 'add' ? 'Docke Added Self-Role' : 'Docke Removed Self-Role',
        action === 'add'
          ? `**${escapeText(role.name, 80)}** is now available in the role menu.`
          : `**${escapeText(role.name, 80)}** was removed from the role menu.`,
        guild.id,
      ));
      return;
    }

    if (action === 'reset') {
      const previous = getSelfRoleIds(guild.id);
      if (!previous.length) {
        await ctx.reply(card({ type: 'info', title: 'Docke Self-Roles', icon: 'user', iconGuild: guild.id, body: '> The role menu is already empty.', timestamp: true }));
        return;
      }
      setSelfRoleIds(guild.id, []);
      await logEvent(guild, {
        title: 'Changed Configuration',
        blocks: [kvBlock([
          ['Setting', 'Self-role menu'],
          ['Action', 'Reset'],
          ['Removed Roles', String(previous.length)],
          ['Moderator', userLine(member.user)],
        ])],
      });
      await ctx.reply(resultCard('Docke Reset Self-Roles', `Removed **${previous.length}** role${previous.length === 1 ? '' : 's'} from the menu.`, guild.id));
      return;
    }

    if (action === 'panel') {
      const { id: channelId } = extractChannelTarget(rest);
      const channel = channelId ? await resolveChannel(guild, channelId) : ctx.channel;
      if (!channel || channel.guild?.id !== guild.id) throw new UserError('Choose a text channel in this server.');
      if (!channel.isTextBased?.() || channel.isThread?.() || channel.isVoiceBased?.()) {
        throw new UserError('The role menu must be posted in a regular text channel.');
      }
      const perms = channel.permissionsFor?.(guild.members.me);
      if (!perms?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages])) {
        throw new UserError('I need **View Channel** and **Send Messages** in the selected channel.');
      }
      const roles = getSelfRoleIds(guild.id)
        .map(id => guild.roles.cache.get(id))
        .filter(Boolean);
      const sent = await channel.send(payloadFromCard(buildSelfRolePanel(guild, roles)));
      await logEvent(guild, {
        title: 'Changed Configuration',
        blocks: [kvBlock([
          ['Setting', 'Self-role menu'],
          ['Action', 'Posted panel'],
          ['Channel', `<#${channel.id}>`],
          ['Roles', String(roles.length)],
          ['Moderator', userLine(member.user)],
        ])],
      });
      await ctx.reply(resultCard('Docke Sent Role Menu', `The self-role menu was posted in <#${channel.id}>${sent?.id ? ` (message \`${sent.id}\`)` : ''}.`, guild.id));
      return;
    }

    throw new UserError(`Unknown action.\n\n**Usage**\n\`${ctx.prefix}roles add @role\` • \`${ctx.prefix}roles remove @role\` • \`${ctx.prefix}roles list\` • \`${ctx.prefix}roles reset\` • \`${ctx.prefix}roles panel [#channel]\``);
  },
};
