'use strict';

const { extractRoleTarget } = require('../../utils/parse');
const { UserError } = require('../../utils/errors');
const { card, escapeText } = require('../../utils/ui');
const { resolveRole } = require('../../utils/discord');
const { getAutoRoleIds, setAutoRoleIds } = require('../../systems/settings');
const { roleGuardReason } = require('../../systems/rolemgr');
const { autoRolePowerIssue } = require('../../systems/autorole');
const { logEvent, kvBlock, userLine } = require('../../systems/modlog');

const MAX_AUTOROLES = 25;

function roleSetupIssue(guild, role) {
  const bot = guild.members?.me;
  if (!role) return 'That role could not be found.';
  const powerIssue = autoRolePowerIssue(role);
  if (powerIssue) return powerIssue;
  if (!bot) return 'I could not resolve my server member. Please try again later.';
  // During setup there is no target member yet; validate against a synthetic
  // low-ranked target, then re-check against the joining member at runtime.
  const target = {
    id: 'autorole-validation',
    // discord.js compares real Role objects only; @everyone is the lowest one.
    roles: { highest: guild.roles.everyone },
    user: { id: 'autorole-validation' },
  };
  return roleGuardReason(guild, bot, target, role);
}

module.exports = {
  name: 'autorole',
  aliases: ['autoroles'],
  category: 'Roles',
  description: 'Assign configured roles automatically when members join.',
  usage: '.autorole add @role | remove @role | list | reset',
  permissions: ['ManageRoles'],
  botPermissions: ['ManageRoles'],
  cooldown: 2,
  async execute(ctx) {
    const { guild, member } = ctx;
    const raw = String(ctx.rawArgs || '').trim();
    const [actionRaw, ...tail] = raw.split(/\s+/);
    const action = (actionRaw || 'list').toLowerCase();
    const rest = tail.join(' ').trim();
    const ids = getAutoRoleIds(guild.id);

    if (action === 'list' || action === 'status') {
      const lines = ids.map((id, index) => {
        const role = guild.roles?.cache?.get?.(id);
        return role ? `${index + 1}. **${escapeText(role.name, 80)}** (<@&${role.id}>)` : `${index + 1}. Missing role (\`${id}\`)`;
      });
      await ctx.reply(card({
        type: 'info',
        title: 'Docke Autoroles',
        icon: 'user',
        iconGuild: guild.id,
        body: ids.length ? `> **${ids.length}** role${ids.length === 1 ? '' : 's'} are assigned when members join.` : '> No automatic join roles are configured.',
        blocks: [
          ...(lines.length ? [lines.join('\n')] : []),
          `-# Verification may also apply the configured unverified role when enabled.\n-# Use \`${ctx.prefix}autorole add @role\`, \`${ctx.prefix}autorole remove @role\`, or \`${ctx.prefix}autorole reset\`.`,
        ],
        timestamp: true,
      }));
      return;
    }

    if (action === 'add' || action === 'remove') {
      const { id } = extractRoleTarget(rest);
      if (!id) throw new UserError(`Mention a role or provide its ID.\n\n**Usage**\n\`${ctx.prefix}autorole ${action} @role\``);
      const role = await resolveRole(guild, id);
      if (!role) throw new UserError('That role could not be found in this server.');
      if (action === 'add') {
        if (ids.includes(role.id)) throw new UserError('That role is already an autorole.');
        if (ids.length >= MAX_AUTOROLES) throw new UserError(`A server can configure up to **${MAX_AUTOROLES}** autoroles.`);
        const issue = roleSetupIssue(guild, role);
        if (issue) throw new UserError(issue);
        setAutoRoleIds(guild.id, [...ids, role.id]);
      } else {
        if (!ids.includes(role.id)) throw new UserError('That role is not in the autorole list.');
        setAutoRoleIds(guild.id, ids.filter(roleId => roleId !== role.id));
      }
      await logEvent(guild, {
        title: 'Changed Configuration',
        blocks: [kvBlock([
          ['Setting', 'Join autoroles'],
          ['Action', action === 'add' ? 'Added role' : 'Removed role'],
          ['Role', `${escapeText(role.name, 80)} \`${role.id}\``],
          ['Moderator', userLine(member.user)],
        ])],
      });
      await ctx.reply(card({
        type: 'success',
        title: action === 'add' ? 'Docke Added Autorole' : 'Docke Removed Autorole',
        icon: 'user',
        iconGuild: guild.id,
        body: action === 'add'
          ? `> **${escapeText(role.name, 80)}** will be assigned to new members.`
          : `> **${escapeText(role.name, 80)}** will no longer be assigned automatically.`,
        timestamp: true,
      }));
      return;
    }

    if (action === 'reset') {
      if (!ids.length) {
        await ctx.reply(card({ type: 'info', title: 'Docke Autoroles', icon: 'user', iconGuild: guild.id, body: '> No autoroles are configured.', timestamp: true }));
        return;
      }
      setAutoRoleIds(guild.id, []);
      await logEvent(guild, {
        title: 'Changed Configuration',
        blocks: [kvBlock([
          ['Setting', 'Join autoroles'],
          ['Action', 'Reset'],
          ['Removed Roles', String(ids.length)],
          ['Moderator', userLine(member.user)],
        ])],
      });
      await ctx.reply(card({ type: 'success', title: 'Docke Reset Autoroles', icon: 'user', iconGuild: guild.id, body: `> Removed **${ids.length}** autorole${ids.length === 1 ? '' : 's'}.`, timestamp: true }));
      return;
    }

    throw new UserError(`Unknown action.\n\n**Usage**\n\`${ctx.prefix}autorole add @role\` • \`${ctx.prefix}autorole remove @role\` • \`${ctx.prefix}autorole list\` • \`${ctx.prefix}autorole reset\``);
  },
};
