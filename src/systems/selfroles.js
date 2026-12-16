'use strict';

/**
 * Self-assignable role menu (`.roles`, v2.0).
 *
 * Admins choose which roles members may pick for themselves with
 * `.roles add @role` / `.roles remove @role`. `.roles panel [#channel]` posts
 * a grey button menu (max 25 roles per panel) where members toggle roles by
 * clicking. Every click re-validates:
 *   - the role is still in the self-role list,
 *   - the role still exists and is not @everyone / managed,
 *   - the role is below the bot's highest role and the bot can Manage Roles.
 *
 * Interaction ids: `selfroles:toggle:<roleId>`.
 */

const { PermissionFlagsBits } = require('discord.js');
const { createLogger } = require('../utils/logger');
const { UserError, friendlyDiscordError } = require('../utils/errors');
const {
  card,
  escapeText,
  kvLines,
  actionRow,
  button,
} = require('../utils/ui');
const { ackComponent, sendEphemeral } = require('../utils/interact');
const { resolveRole } = require('../utils/discord');
const { registerNamespace } = require('./interactions');
const { getSelfRoleIds, setSelfRoleIds } = require('./settings');
const { roleGuardReason, applyRoleChange, manageableRolesFor } = require('./rolemgr');

const log = createLogger('SelfRoles');

const MAX_PANEL_BUTTONS = 25; // 5 action rows × 5 buttons
const MAX_SELF_ROLES = 25;
const MAX_ROLE_NAME = 80;

// --------------------------------------------------------------- validation

/** Why a role cannot be offered as a self-role, or null when it is fine. */
function selfRoleIssue(guild, role) {
  if (!guild || !role) return 'That role does not exist anymore.';
  if (role.id === guild.id) return 'The @everyone role cannot be a self-role.';
  if (role.managed) return 'Managed or integration roles cannot be self-roles.';
  const me = guild.members?.me || null;
  if (me) {
    const hasManage = typeof me.permissions?.has !== 'function' || me.permissions.has(PermissionFlagsBits.ManageRoles);
    if (!hasManage) return 'I am missing the **Manage Roles** permission.';
    const botHighest = me.roles?.highest;
    if (botHighest && typeof role.comparePositionTo === 'function') {
      // comparePositionTo(role) > 0 means `botHighest` is above `role`.
      if (typeof botHighest.comparePositionTo === 'function' && botHighest.comparePositionTo(role) <= 0) {
        return 'That role is at or above my highest role.';
      }
      if (typeof role.position === 'number' && typeof botHighest.position === 'number' && role.position >= botHighest.position) {
        return 'That role is at or above my highest role.';
      }
    }
  }
  return null;
}

/** True when a role (by id) may still be handed out by the panel. */
function isSelfRoleUsable(guild, roleId) {
  const role = guild?.roles?.cache?.get?.(roleId);
  if (!role) return false;
  return !selfRoleIssue(guild, role);
}

// ------------------------------------------------------------------ helpers

/** Resolve the self-role list to existing, usable roles. */
function resolveSelfRoles(guild, ids = getSelfRoleIds(guild?.id)) {
  const roles = [];
  for (const id of ids) {
    const role = guild?.roles?.cache?.get?.(id);
    if (role) roles.push(role);
  }
  return roles;
}

/** Build the public role menu card (grey buttons, 5 per row, max 25). */
function buildSelfRolePanel(guild, rolesOverride) {
  const gid = guild?.id || null;
  const roles = (rolesOverride || resolveSelfRoles(guild)).slice(0, MAX_PANEL_BUTTONS);
  if (!roles.length) {
    return card({
      type: 'info',
      title: 'Docke Role Menu',
      icon: 'user',
      iconGuild: gid,
      body: '> No self-roles are configured yet.',
      blocks: ['An administrator can add one with `.roles add @role` and then post the menu with `.roles panel`.'],
      timestamp: true,
    });
  }
  const rows = [];
  for (let i = 0; i < roles.length; i += 5) {
    const slice = roles.slice(i, i + 5);
    rows.push(
      actionRow(
        ...slice.map(role =>
          button({
            id: `selfroles:toggle:${role.id}`,
            label: shortenLabel(role.name),
          }),
        ),
      ),
    );
  }
  return card({
    type: 'info',
    title: 'Docke Role Menu',
    icon: 'user',
    iconGuild: gid,
    body: '> Click a role button to add or remove that role from yourself.',
    blocks: [
      kvLines([['Roles', `${roles.length} role${roles.length === 1 ? '' : 's'} available`]]),
      '-# Pick the roles that fit you — click again to remove one.',
    ],
    rows,
    timestamp: true,
  });
}

function shortenLabel(name) {
  const clean = String(name || 'Role').replace(/\s+/g, ' ').trim() || 'Role';
  return clean.length > 80 ? `${clean.slice(0, 77)}...` : clean;
}

/** Admin listing card for `.roles list`. */
function buildSelfRoleListCard(guild) {
  const gid = guild?.id || null;
  const ids = getSelfRoleIds(guild?.id);
  if (!ids.length) {
    return card({
      type: 'info',
      title: 'Docke Self-Roles',
      icon: 'user',
      iconGuild: gid,
      body: '> No self-roles are configured yet.',
      blocks: ['Add a role with `.roles add @role`, then post the menu with `.roles panel`.'],
      timestamp: true,
    });
  }
  const lines = ids.map((id, index) => {
    const role = guild?.roles?.cache?.get?.(id);
    if (!role) return `${index + 1}. \`${id}\` — role no longer exists`;
    const issue = selfRoleIssue(guild, role);
    return `${index + 1}. **${escapeText(role.name, MAX_ROLE_NAME)}** \`${id}\`${issue ? ` — ${issue}` : ''}`;
  });
  return card({
    type: 'info',
    title: 'Docke Self-Roles',
    icon: 'user',
    iconGuild: gid,
    body: `> **${ids.length}** self-role${ids.length === 1 ? '' : 's'} are available to members.`,
    blocks: [
      lines.join('\n'),
      '-# `.roles add @role` adds one • `.roles remove @role` removes one • `.roles panel [#channel]` posts the menu.',
    ],
    timestamp: true,
  });
}

// ------------------------------------------------------------- management

async function addSelfRole(guild, role) {
  const ids = getSelfRoleIds(guild.id);
  if (ids.includes(role.id)) throw new UserError(`**${escapeText(role.name, MAX_ROLE_NAME)}** is already a self-role.`);
  if (ids.length >= MAX_SELF_ROLES) {
    throw new UserError(`A server can offer at most **${MAX_SELF_ROLES}** self-roles (one full role menu panel).`);
  }
  const issue = selfRoleIssue(guild, role);
  if (issue) throw new UserError(issue);
  setSelfRoleIds(guild.id, [...ids, role.id]);
  return [...ids, role.id];
}

async function removeSelfRole(guild, roleId) {
  const ids = getSelfRoleIds(guild.id);
  if (!ids.includes(roleId)) throw new UserError('That role is not in the self-role list.');
  const next = ids.filter(id => id !== roleId);
  setSelfRoleIds(guild.id, next);
  return next;
}

// ----------------------------------------------------------- interactions

/** Toggle a self-role for the member who pressed the button. */
async function toggleSelfRole(interaction, roleId) {
  const guild = interaction.guild;
  const member = interaction.member;
  await ackComponent(interaction);
  if (!guild || !member) {
    await sendEphemeral(
      interaction,
      card({ type: 'error', title: 'Docke Error', body: '> This role menu only works inside a server.', timestamp: true }),
    );
    return;
  }
  const ids = getSelfRoleIds(guild.id);
  if (!ids.includes(roleId)) {
    await sendEphemeral(
      interaction,
      card({ type: 'error', title: 'Docke Error', body: '> That role is no longer available in this menu.', timestamp: true }),
    );
    return;
  }
  const role = guild.roles?.cache?.get?.(roleId) || (await resolveRole(guild, roleId));
  // The shared moderator guard rejects an actor managing their own role rank.
  // For a self-service toggle, use a synthetic lower-ranked target for the
  // hierarchy comparison while preserving the real member's permissions for
  // privilege-escalation checks. `applyRoleChange` still targets the real user.
  const guardTarget = { id: member.id, user: member.user, roles: { highest: { id: 'self-role-target', position: -1 } } };
  const roleGuard = roleGuardReason(guild, member, guardTarget, role);
  const canManage = manageableRolesFor(guild, member, guardTarget).some(candidate => candidate.id === role.id);
  if (roleGuard || !canManage) {
    await sendEphemeral(
      interaction,
      card({ type: 'error', title: 'Docke Error', body: `> ${roleGuard || 'That role can no longer be assigned safely.'}`, timestamp: true }),
    );
    return;
  }
  const hasRole = member.roles?.cache?.has?.(role.id) || false;
  try {
    await applyRoleChange(guild, member, member, role, hasRole ? 'remove' : 'add', 'Self-role menu');
    await sendEphemeral(
      interaction,
      card({
        type: hasRole ? 'neutral' : 'success',
        title: hasRole ? 'Docke Removed Role' : 'Docke Added Role',
        icon: 'user',
        iconGuild: guild.id,
        body: hasRole
          ? `> The role **${escapeText(role.name, MAX_ROLE_NAME)}** was removed from you.`
          : `> You now have the role **${escapeText(role.name, MAX_ROLE_NAME)}**.`,
        timestamp: true,
      }),
    );
  } catch (error) {
    log.debug('Self-role toggle failed', error);
    await sendEphemeral(
      interaction,
      card({
        type: 'error',
        title: 'Docke Error',
        body: `> The role could not be changed: ${friendlyDiscordError(error)}`,
        timestamp: true,
      }),
    );
  }
}

async function handleSelfRoleButton(interaction, parts) {
  const roleId = Array.isArray(parts?.rest) ? parts.rest[0] : '';
  return toggleSelfRole(interaction, roleId);
}

registerNamespace('selfroles', {
  button: handleSelfRoleButton,
});

module.exports = {
  MAX_PANEL_BUTTONS,
  MAX_SELF_ROLES,
  MAX_ROLE_NAME,
  selfRoleIssue,
  isSelfRoleUsable,
  resolveSelfRoles,
  buildSelfRolePanel,
  buildSelfRoleListCard,
  addSelfRole,
  removeSelfRole,
  toggleSelfRole,
  _internal: { handleSelfRoleButton },
};
