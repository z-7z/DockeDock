'use strict';

/**
 * Interactive role manager panel (`.mange-r @user`).
 *
 * - Bound to the invoker and target member.
 * - Re-validates permissions, role hierarchy and privilege escalation rules
 *   on every button and select-menu interaction.
 * - Never manages @everyone, managed/integration roles, roles at or above the
 *   bot's highest role, or roles the acting moderator cannot manage.
 * - Old panels expire gracefully (components disabled / stale interactions
 *   answered ephemerally).
 */

const {
  PermissionFlagsBits,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
} = require('discord.js');
const { UserError, friendlyDiscordError } = require('../utils/errors');
const {
  card,
  payloadFromCard,
  escapeText,
  bulletList,
  clampText,
  actionRow,
  button,
  select,
  ButtonStyle,
  kvLines,
} = require('../utils/ui');
const {
  ackComponent,
  finishReply,
} = require('../utils/interact');
const { logEvent, kvBlock, userLine, markOwnAction } = require('./modlog');
const { resolveMember, hasPermission } = require('../utils/discord');
const { registerNamespace } = require('./interactions');
const { icon } = require('../utils/icons');


const PANEL_TTL_MS = 10 * 60 * 1000;
const PAGE_SIZE = 25;
const sessions = new Map(); // sessionId -> session
let sessionSeq = 0;

function newSessionId() {
  sessionSeq += 1;
  return `rm${sessionSeq.toString(36)}${Date.now().toString(36)}`;
}

function getSession(id) {
  const session = sessions.get(id);
  if (!session) return null;
  if (session.expiresAt <= Date.now()) {
    sessions.delete(id);
    return null;
  }
  return session;
}

function cleanupSession(id) {
  sessions.delete(id);
}

function sweepSessions(client) {
  const now = Date.now();
  for (const [id, session] of sessions) {
    if (session.expiresAt <= now) {
      sessions.delete(id);
      // Best-effort: disable the panel message.
      (async () => {
        try {
          const channel = await client.channels.fetch(session.channelId).catch(() => null);
          if (!channel?.isTextBased()) return;
          const message = await channel.messages.fetch(session.messageId).catch(() => null);
          if (!message) return;
          await message.edit(payloadFromCard(renderExpiredPanel(session))).catch(() => {});
        } catch {
          // channel/message gone
        }
      })();
    }
  }
}

let sweeperTimer = null;

function startSweeper(client) {
  if (sweeperTimer) clearInterval(sweeperTimer);
  sweeperTimer = setInterval(() => sweepSessions(client), 60 * 1000);
  if (typeof sweeperTimer.unref === 'function') sweeperTimer.unref();
  return sweeperTimer;
}

/**
 * Returns a reason string when `actor` may not assign/remove `role`, or null.
 * Shared by `.role`, `.unrole` and the role manager panel.
 */
function roleGuardReason(guild, actorMember, targetMember, role) {
  if (!guild || !actorMember || !targetMember || !role) return 'Missing role data.';
  if (role.id === guild.id) return 'The @everyone role cannot be managed.';
  if (role.managed) return 'Managed or integration roles cannot be managed.';
  if (actorMember.id !== guild.ownerId) {
    if (!hasPermission(actorMember, PermissionFlagsBits.ManageRoles)) {
      return 'You need the **Manage Roles** permission.';
    }
    if (actorMember.roles.highest.comparePositionTo(role) <= 0) {
      return 'That role is at or above your highest role.';
    }
    if (actorMember.roles.highest.comparePositionTo(targetMember.roles.highest) <= 0) {
      return 'You cannot manage roles for a member whose highest role is at or above yours.';
    }
  }
  const me = guild.members.me;
  if (!me) return 'I am not a member of this server.';
  if (me.id !== guild.ownerId) {
    if (!hasPermission(me, PermissionFlagsBits.ManageRoles)) {
      return 'I am missing the **Manage Roles** permission.';
    }
    if (me.roles.highest.comparePositionTo(role) <= 0) {
      return 'That role is at or above my highest role.';
    }
  }
  // Privilege escalation protection: non-administrators may not hand out
  // permissions they do not hold themselves.
  const actorIsAdmin = actorMember.id === guild.ownerId || hasPermission(actorMember, PermissionFlagsBits.Administrator);
  if (!actorIsAdmin) {
    const rolePerms = role.permissions;
    if (rolePerms.has(PermissionFlagsBits.Administrator)) {
      return 'Only administrators can manage a role with the Administrator permission.';
    }
    const missingForActor = rolePerms.toArray().filter(flag => !actorMember.permissions.has(flag));
    if (missingForActor.length) {
      return 'That role has permissions you do not have, so you cannot manage it.';
    }
    if (!hasPermission(me, PermissionFlagsBits.Administrator)) {
      const missingForBot = rolePerms.toArray().filter(flag => !me.permissions.has(flag));
      if (missingForBot.length) {
        return 'That role has permissions I do not have, so I cannot manage it.';
      }
    }
  }
  return null;
}

async function applyRoleChange(guild, actorMember, targetMember, role, action, source) {
  const reason = `DockeDock role manager (${action}) by ${actorMember.user.username} (${actorMember.id})`;
  if (action === 'add') {
    if (targetMember.roles.cache.has(role.id)) {
      throw new UserError(`<@${targetMember.id}> already has the role **${escapeText(role.name, 80)}**.`);
    }
    await targetMember.roles.add(role.id, reason);
  } else {
    if (!targetMember.roles.cache.has(role.id)) {
      throw new UserError(`<@${targetMember.id}> does not have the role **${escapeText(role.name, 80)}**.`);
    }
    await targetMember.roles.remove(role.id, reason);
  }
  markOwnAction(guild.id, 'roles', targetMember.id);
  await logEvent(guild, {
    type: 'neutral',
    title: 'Updated Roles',
    blocks: [
      kvBlock([
        ['Member', userLine(targetMember.user)],
        ['Role', `${escapeText(role.name, 80)} \`${role.id}\``],
        ['Action', action === 'add' ? 'Role added' : 'Role removed'],
        ['Moderator', userLine(actorMember.user)],
        ['Source', source || 'Role manager'],
      ]),
    ],
  });
}

// ------------------------------------------------------------ rendering

function manageableRolesFor(guild, actorMember, targetMember) {
  return [...guild.roles.cache.values()]
    .filter(role => !roleGuardReason(guild, actorMember, targetMember, role))
    .sort((a, b) => b.position - a.position);
}

function memberRoleList(targetMember) {
  const roles = [...targetMember.roles.cache.values()].filter(role => role.id !== targetMember.guild.id);
  if (!roles.length) return 'None';
  return bulletList(
    roles.sort((a, b) => b.position - a.position).map(role => `${escapeText(role.name, 80)} \`${role.id}\``),
    { maxChars: 900 },
  );
}

function renderPanel(session, actorMember, targetMember, notice) {
  const guild = session.guild;
  const roleCount = targetMember.roles.cache.size;
  const manageable = manageableRolesFor(guild, actorMember, targetMember);

  const blocks = [];
  if (notice) blocks.push(notice);
  blocks.push(
    kvLines([
      ['Member', `${escapeText(targetMember.user.username, 64)} (${targetMember.id})`],
      ['Current Roles', memberRoleList(targetMember)],
      ['Total Role Count', `${roleCount}`],
      [
        'Roles You Can Manage',
        manageable.length
          ? bulletList(manageable.map(role => `${escapeText(role.name, 80)} \`${role.id}\``), { maxChars: 900 })
          : 'None. You cannot manage any role for this member.',
      ],
    ]),
  );
  blocks.push('-# Only authorized staff can use this panel. It is bound to the moderator who opened it.');

  const rows = [
    actionRow(
      select({
        id: `rolemgr:menu:${session.id}`,
        placeholder: 'Choose what to do with this member',
        options: [
          // v1.7: dropdown options carry their 3D icon when uploaded.
          {
            label: 'Add Role',
            value: 'add',
            emoji: icon('safe', guild?.id) || undefined,
            description: manageable.length ? 'Pick a role to give to this member' : 'No manageable roles for this member',
          },
          {
            label: 'Remove Role',
            value: 'remove',
            emoji: icon('deny', guild?.id) || undefined,
            description: manageable.length ? 'Pick a role to take away from this member' : 'No manageable roles for this member',
          },
          {
            label: 'Refresh Panel',
            value: 'refresh',
            emoji: icon('gear', guild?.id) || undefined,
            description: 'Reload the member roles and permissions',
          },
          {
            label: 'Close Panel',
            value: 'close',
            emoji: icon('lock', guild?.id) || undefined,
            description: 'Close this role manager panel',
          },
        ],
      }),
    ),
  ];

  return card({
    type: 'info',
    title: 'Docke Role Manager',
    icon: 'user',
    iconGuild: guild?.id,
    thumbnail: targetMember.user.displayAvatarURL({ extension: 'png', size: 128 }),
    blocks,
    rows,
    timestamp: true,
  });
}

function renderExpiredPanel(session) {
  return card({
    type: 'neutral',
    title: 'Docke Role Manager',
    body: '> This role manager panel has expired. Run `.mange-r @user` again to open a new one.',
    timestamp: true,
  });
}

function renderRoleSelect(session, mode, page, actorMember, targetMember) {
  const guild = session.guild;
  const all = manageableRolesFor(guild, actorMember, targetMember);
  let pool = all;
  if (mode === 'remove') {
    pool = all.filter(role => targetMember.roles.cache.has(role.id));
  } else {
    pool = all.filter(role => !targetMember.roles.cache.has(role.id));
  }
  const totalPages = Math.max(1, Math.ceil(pool.length / PAGE_SIZE));
  const safePage = Math.min(Math.max(0, page), totalPages - 1);
  const pageItems = pool.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE);

  const options = pageItems.map(role =>
    new StringSelectMenuOptionBuilder()
      .setLabel(clampText(role.name || 'Unnamed', 100))
      .setValue(role.id)
      .setDescription(clampText(`${role.members.size} member(s) • ${role.id}`, 100)),
  );

  const rows = [];
  if (options.length) {
    rows.push(
      actionRow(
        new StringSelectMenuBuilder()
          .setCustomId(`rolemgr:pick:${session.id}:${mode}:${safePage}`)
          .setPlaceholder(`Select a role to ${mode}`)
          .setMinValues(1)
          .setMaxValues(1)
          .addOptions(options),
      ),
    );
  }
  if (totalPages > 1) {
    rows.push(
      actionRow(
        button({
          id: `rolemgr:page:${session.id}:${mode}:${safePage - 1}`,
          label: 'Previous',
          style: ButtonStyle.Secondary,
          disabled: safePage <= 0,
        }),
        button({
          id: `rolemgr:page:${session.id}:${mode}:${safePage + 1}`,
          label: 'Next',
          style: ButtonStyle.Secondary,
          disabled: safePage >= totalPages - 1,
        }),
      ),
    );
  }
  rows.push(
    actionRow(button({ id: `rolemgr:back:${session.id}`, label: 'Back', style: ButtonStyle.Secondary })),
  );

  return card({
    type: 'info',
    title: mode === 'add' ? 'Add Role' : 'Remove Role',
    body: `> **${escapeText(targetMember.user.username, 64)}** (${targetMember.id})`,
    blocks: [
      options.length
        ? `Select a role to ${mode} from the list below.`
        : mode === 'add'
          ? 'No roles can be added to this member.'
          : 'This member has no roles you can remove.',
      options.length && totalPages > 1 ? `-# Page ${safePage + 1} of ${totalPages}. Use Previous and Next to browse.` : '',
    ].filter(Boolean),
    rows,
    timestamp: true,
  });
}

// ------------------------------------------------------------ interactions

async function resolveInteractionContext(interaction, sessionId, { requireTarget = true } = {}) {
  const session = getSession(sessionId);
  if (!session || session.guildId !== interaction.guildId) {
    throw new UserError('This role manager panel has expired. Run `.mange-r @user` again.', {
      title: 'Docke Error',
    });
  }
  if (interaction.user.id !== session.invokerId) {
    throw new UserError('This role manager panel belongs to another moderator.', {
      title: 'Docke Error',
    });
  }
  const guild = interaction.guild;
  const actorMember = await resolveMember(guild, session.invokerId);
  if (!actorMember) throw new UserError('The moderator who opened this panel is no longer in the server.');
  if (!hasPermission(actorMember, PermissionFlagsBits.ManageRoles) && actorMember.id !== guild.ownerId) {
    throw new UserError('You no longer have the **Manage Roles** permission.');
  }
  let targetMember = null;
  if (requireTarget) {
    targetMember = await resolveMember(guild, session.targetId);
    if (!targetMember) throw new UserError('The target member is no longer in this server.');
  }
  session.expiresAt = Date.now() + PANEL_TTL_MS;
  return { session, guild, actorMember, targetMember };
}

async function handleButton(interaction, { action, rest }) {
  const sessionId = rest[0];
  // Acknowledge immediately: resolving members and roles can hit the API.
  const acknowledged = await ackComponent(interaction);

  if (action === 'close') {
    await resolveInteractionContext(interaction, sessionId, { requireTarget: false });
    cleanupSession(sessionId);
    await finishReply(
      interaction,
      card({
        type: 'neutral',
        title: 'Docke Role Manager',
        body: '> The role manager panel was closed.',
        timestamp: true,
      }),
      { acknowledged },
    );
    return;
  }

  const { session, actorMember, targetMember } = await resolveInteractionContext(interaction, sessionId);

  if (action === 'refresh' || action === 'back') {
    await finishReply(interaction, renderPanel(session, actorMember, targetMember), { acknowledged });
    return;
  }

  if (action === 'add' || action === 'remove') {
    await finishReply(interaction, renderRoleSelect(session, action, 0, actorMember, targetMember), { acknowledged });
    return;
  }

  if (action === 'page') {
    const mode = rest[1] === 'remove' ? 'remove' : 'add';
    const page = Number.parseInt(rest[2] || '0', 10) || 0;
    await finishReply(interaction, renderRoleSelect(session, mode, page, actorMember, targetMember), { acknowledged });
    return;
  }

  throw new UserError('Unknown role manager action.');
}

async function handleSelect(interaction, { action, rest }) {
  const sessionId = rest[0];

  // The main panel dropdown routes to the same actions as the old buttons.
  if (action === 'menu') {
    const choice = (interaction.values && interaction.values[0]) || '';
    if (choice === 'add' || choice === 'remove') {
      await handleButton(interaction, { action: choice, rest: [sessionId] });
      return;
    }
    if (choice === 'refresh' || choice === 'close') {
      await handleButton(interaction, { action: choice, rest: [sessionId] });
      return;
    }
    throw new UserError('Unknown role manager action.');
  }

  if (action !== 'pick') throw new UserError('Unknown role manager selection.');

  // Picking a role applies a Discord role change: acknowledge first.
  const acknowledged = await ackComponent(interaction);
  const mode = rest[1] === 'remove' ? 'remove' : 'add';
  const { session, guild, actorMember, targetMember } = await resolveInteractionContext(interaction, sessionId);

  const roleId = interaction.values[0];
  const role = guild.roles.cache.get(roleId);
  if (!role) throw new UserError('That role no longer exists.');

  const guard = roleGuardReason(guild, actorMember, targetMember, role);
  if (guard) throw new UserError(guard);

  try {
    await applyRoleChange(guild, actorMember, targetMember, role, mode, 'Role manager');
  } catch (error) {
    if (error instanceof UserError) throw error;
    throw new UserError(`The role change failed: ${friendlyDiscordError(error)}`);
  }

  const refreshed = (await resolveMember(guild, session.targetId)) || targetMember;
  const notice = mode === 'add'
    ? `> Role **${escapeText(role.name, 80)}** was added to this member.`
    : `> Role **${escapeText(role.name, 80)}** was removed from this member.`;
  await finishReply(interaction, renderPanel(session, actorMember, refreshed, notice), { acknowledged });
}

registerNamespace('rolemgr', {
  button: handleButton,
  select: handleSelect,
});

// ------------------------------------------------------------ command entry

async function openRoleManager(ctx, targetMember) {
  const guild = ctx.guild;
  const invoker = ctx.member;
  if (invoker.id !== guild.ownerId && !hasPermission(invoker, PermissionFlagsBits.ManageRoles)) {
    throw new UserError('You need the **Manage Roles** permission to use the role manager.');
  }
  const me = guild.members.me;
  if (!me || (me.id !== guild.ownerId && !hasPermission(me, PermissionFlagsBits.ManageRoles))) {
    throw new UserError('I am missing the **Manage Roles** permission.');
  }
  if (invoker.id !== guild.ownerId && invoker.roles.highest.comparePositionTo(targetMember.roles.highest) <= 0) {
    throw new UserError('You cannot manage roles for a member whose highest role is at or above yours.');
  }

  const id = newSessionId();
  const session = {
    id,
    guildId: guild.id,
    guild,
    channelId: ctx.channel.id,
    messageId: null,
    invokerId: invoker.id,
    targetId: targetMember.id,
    expiresAt: Date.now() + PANEL_TTL_MS,
  };
  sessions.set(id, session);

  const sent = await ctx.reply(renderPanel(session, invoker, targetMember));
  if (sent) session.messageId = sent.id;
  return session;
}

module.exports = {
  openRoleManager,
  startSweeper,
  roleGuardReason,
  applyRoleChange,
  manageableRolesFor,
  sessions,
  PANEL_TTL_MS,
  _internal: { renderPanel, renderRoleSelect, renderExpiredPanel, handleButton, handleSelect },
};
