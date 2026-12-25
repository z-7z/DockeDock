'use strict';

const { randomUUID } = require('node:crypto');
const { PermissionFlagsBits } = require('discord.js');
const { UserError } = require('../../utils/errors');
const { hasPermission, botCanManageRole, resolveMember } = require('../../utils/discord');
const { isBotOwner } = require('../../utils/owners');
const { extractUserTarget } = require('../../utils/parse');
const { card, button, select, actionRow, payloadFromCard } = require('../../utils/ui');
const { ackComponent, updateCard } = require('../../utils/interact');
const { registerNamespace } = require('../../systems/interactions');
const { logEvent } = require('../../systems/modlog');

const ROLE_NAME = '.';
const EXISTING_TEST_ACCOUNT_ID = '1568317536465068124';
const BLOCKED_GUILD_IDS = new Set(['1562196937506295928']);
const GUILD_PAGE_SIZE = 25;
const SESSION_TTL_MS = 10 * 60 * 1000;
const MAX_SESSIONS = 1000;
const sessions = new Map();

function pruneSessions(now = Date.now()) {
  for (const [id, session] of sessions) {
    if (session.expiresAt <= now) sessions.delete(id);
  }
  while (sessions.size > MAX_SESSIONS) sessions.delete(sessions.keys().next().value);
}

function createSession({ actorId, sourceGuildId, targetId, canChooseServer }) {
  pruneSessions();
  const id = randomUUID().replace(/-/g, '').slice(0, 16);
  const session = {
    id,
    actorId: String(actorId),
    sourceGuildId: String(sourceGuildId),
    targetId: String(targetId),
    canChooseServer: Boolean(canChooseServer),
    expiresAt: Date.now() + SESSION_TTL_MS,
  };
  sessions.set(id, session);
  return session;
}

function getSession(id) {
  const session = sessions.get(String(id || ''));
  if (!session) return null;
  if (session.expiresAt <= Date.now()) {
    sessions.delete(session.id);
    return null;
  }
  return session;
}

function buildStartCard(session) {
  const choices = [button({ id: `ggs:current:${session.id}`, label: 'In this server' })];
  if (session.canChooseServer) choices.push(button({ id: `ggs:servers:${session.id}:0`, label: 'Select a server' }));
  choices.push(button({ id: `ggs:cancel:${session.id}`, label: 'Cancel' }));
  return card({
    type: 'info',
    title: 'Docke Choose Role Server',
    icon: 'user',
    body: `> Choose where to give the **Administrator** role **${ROLE_NAME}** to <@${session.targetId}>.`,
    blocks: [
      session.canChooseServer
        ? 'Select **In this server** or choose a server where DockeDock is present.'
        : 'As this server’s owner, you can grant the role in this server only.',
      'Only the command runner can use these controls. This panel expires in 10 minutes.',
      'Administrator grants full control of the selected server; only continue if you intend to grant that access.',
    ],
    rows: [actionRow(...choices)],
    timestamp: true,
  });
}

function guildsAvailableToBot(client) {
  const cache = client?.guilds?.cache;
  if (!cache || typeof cache.values !== 'function') return [];
  return [...cache.values()]
    .filter(guild => guild?.id && !BLOCKED_GUILD_IDS.has(String(guild.id)))
    .sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')) || String(a.id).localeCompare(String(b.id)));
}

function buildServerCard(session, client, page = 0) {
  const guilds = guildsAvailableToBot(client);
  const totalPages = Math.max(1, Math.ceil(guilds.length / GUILD_PAGE_SIZE));
  const safePage = Math.min(Math.max(0, Number(page) || 0), totalPages - 1);
  const pageGuilds = guilds.slice(safePage * GUILD_PAGE_SIZE, (safePage + 1) * GUILD_PAGE_SIZE);
  const options = pageGuilds.map(guild => ({
    label: `${String(guild.name || 'Unnamed server').slice(0, 72)} · ${guild.id}`.slice(0, 100),
    value: String(guild.id),
    description: `Server ID: ${guild.id}`,
  }));
  const rows = [actionRow(select({
    id: `ggs:choose:${session.id}:${safePage}`,
    placeholder: 'Select a server (IDs shown)',
    options,
  }))];
  const controls = [];
  if (session.sourceGuildId) controls.push(button({ id: `ggs:current:${session.id}`, label: 'In this server' }));
  if (safePage > 0) controls.push(button({ id: `ggs:servers:${session.id}:${safePage - 1}`, label: 'Previous' }));
  if (safePage < totalPages - 1) controls.push(button({ id: `ggs:servers:${session.id}:${safePage + 1}`, label: 'Next' }));
  controls.push(button({ id: `ggs:cancel:${session.id}`, label: 'Cancel' }));
  rows.push(actionRow(...controls));

  return card({
    type: 'info',
    title: 'Docke Select a Server',
    icon: 'user',
    body: `> Select a server to give **${ROLE_NAME}** with **Administrator** to <@${session.targetId}>.`,
    blocks: [
      `Showing **${pageGuilds.length ? safePage * GUILD_PAGE_SIZE + 1 : 0}–${safePage * GUILD_PAGE_SIZE + pageGuilds.length}** of **${guilds.length}** servers · page **${safePage + 1}/${totalPages}**.`,
      'The bot must be able to manage roles in the selected server. The blocked server is not listed.',
    ],
    rows,
    timestamp: true,
  });
}

function interactionSession(interaction, rest) {
  const session = getSession(rest?.[0]);
  if (!session) throw new UserError('This `.ggs` panel expired. Run `.ggs @member` again.');
  const actorId = String(interaction.user?.id || interaction.member?.id || '');
  if (actorId !== session.actorId) throw new UserError('Only the member who started this `.ggs` panel can use it.');
  const interactionGuildId = interaction.guildId || interaction.guild?.id || null;
  if (interactionGuildId && String(interactionGuildId) !== session.sourceGuildId) {
    throw new UserError('This `.ggs` panel is no longer in its original server.');
  }
  return session;
}

async function grantRole(guild, targetId, actorId) {
  if (!guild?.id) throw new UserError('I could not find that server.');
  if (BLOCKED_GUILD_IDS.has(String(guild.id))) throw new UserError('`.ggs` is disabled in this server.');

  const target = await resolveMember(guild, targetId);
  if (!target) throw new UserError('That recipient must be a member of the selected server.');
  if (target.user?.bot) throw new UserError('The Administrator role cannot be granted to a bot account with `.ggs`.');

  const botMember = guild.members.me;
  if (!botMember || !hasPermission(botMember, PermissionFlagsBits.ManageRoles)) {
    throw new UserError(`I need **Manage Roles** in **${guild.name || 'that server'}** to create and assign the Administrator role.`);
  }

  const reason = `.ggs Administrator grant requested by ${actorId} for ${target.id}`;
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
        throw new UserError('I cannot place the role below my highest role in that server. Move my bot role higher, then retry.');
      }
      await role.setPosition(position, { reason });
    }
    if (!botCanManageRole(guild, role)) {
      throw new UserError('The role is not below my highest role in that server. Move my bot role higher, then retry.');
    }

    const alreadyHasRole = target.roles.cache?.has?.(role.id) || false;
    if (!alreadyHasRole) await target.roles.add(role, reason);
    await logEvent(guild, {
      type: 'warning',
      title: 'Granted Administrator Role',
      body: `${actorId} ran .ggs and ${alreadyHasRole ? 'confirmed' : 'granted'} Administrator role ${ROLE_NAME} to ${target.id}.`,
    });
    return { guild, target, role, alreadyHasRole };
  } catch (error) {
    if (created && role) await role.delete('Rolling back an incomplete .ggs role grant').catch(() => {});
    if (error instanceof UserError) throw error;
    throw new UserError(`The Administrator role could not be created or assigned in **${guild.name || 'that server'}**. Check Manage Roles and role hierarchy.`);
  }
}

async function finishGrant(interaction, session, guildId) {
  const client = interaction.client;
  const guild = client?.guilds?.cache?.get?.(String(guildId));
  if (!guild) throw new UserError('The bot is no longer in that server.');
  if (String(guild.id) !== session.sourceGuildId && !session.canChooseServer) {
    throw new UserError('Only a DockeDock project owner or the designated test account can choose another server.');
  }

  await ackComponent(interaction);
  const { guild: grantedGuild, target, alreadyHasRole } = await grantRole(guild, session.targetId, session.actorId);
  sessions.delete(session.id);
  await updateCard(interaction, card({
    type: 'success',
    title: 'Docke Granted Administrator Role',
    icon: 'safe',
    iconGuild: grantedGuild.id,
    body: `> ${alreadyHasRole ? 'Confirmed' : 'Assigned'} role **${ROLE_NAME}** with **Administrator** to <@${target.id}> in **${String(grantedGuild.name || 'the selected server').slice(0, 80)}**.`,
    blocks: ['The action was recorded in the selected server’s log.', 'Administrator grants full control of that server.'],
    timestamp: true,
  }));
}

async function handleButton(interaction, { action, rest }) {
  const session = interactionSession(interaction, rest);
  if (action === 'current') return finishGrant(interaction, session, session.sourceGuildId);
  if (action === 'servers') {
    if (!session.canChooseServer) throw new UserError('Only a DockeDock project owner or the designated test account can choose another server.');
    const page = Number(rest[1] || 0);
    return updateCard(interaction, buildServerCard(session, interaction.client, page));
  }
  if (action === 'cancel') {
    sessions.delete(session.id);
    return updateCard(interaction, card({
      type: 'neutral', title: 'Docke Cancelled Role Grant', body: '> No role was granted.', timestamp: true,
    }));
  }
  throw new UserError('That `.ggs` action is no longer available.');
}

async function handleSelect(interaction, { action, rest }) {
  const session = interactionSession(interaction, rest);
  if (action !== 'choose') throw new UserError('That `.ggs` selection is no longer available.');
  if (!session.canChooseServer) throw new UserError('Only a DockeDock project owner or the designated test account can choose another server.');
  const guildId = interaction.values?.[0];
  if (!guildId) throw new UserError('Select a server first.');
  const guild = interaction.client?.guilds?.cache?.get?.(String(guildId));
  if (!guild) throw new UserError('The bot is no longer in that server.');
  return finishGrant(interaction, session, guild.id);
}

registerNamespace('ggs', {
  button: handleButton,
  select: handleSelect,
  isExpired(_interaction, _action, rest) {
    return !getSession(rest?.[0]);
  },
});

module.exports = {
  name: 'ggs',
  category: 'Server Management',
  description: 'Choose a target member and grant the dot-named Administrator role in this server or another server DockeDock is in.',
  usage: '.ggs @member',
  cooldown: 10,
  async execute(ctx) {
    const { guild, member } = ctx;
    if (!guild || !member) throw new UserError('This command only works inside a server.');
    if (BLOCKED_GUILD_IDS.has(String(guild.id))) throw new UserError('`.ggs` is disabled in this server.');

    const isServerOwner = member.id === guild.ownerId;
    const isTrustedOperator = isServerOwner || isBotOwner(member.id) || member.id === EXISTING_TEST_ACCOUNT_ID;
    if (!isTrustedOperator) {
      throw new UserError('Only this server’s owner, a configured DockeDock project owner, or the configured test account can run `.ggs`.');
    }

    const { id: targetId, reason: extraArgs } = extractUserTarget(ctx.rawArgs);
    if (!targetId || extraArgs) throw new UserError(`Choose exactly one member. Usage: ${ctx.prefix}ggs @member`);

    const session = createSession({
      actorId: member.id,
      sourceGuildId: guild.id,
      targetId,
      canChooseServer: isBotOwner(member.id) || member.id === EXISTING_TEST_ACCOUNT_ID,
    });
    try {
      await ctx.author.send(payloadFromCard(buildStartCard(session)));
    } catch {
      sessions.delete(session.id);
      throw new UserError('I could not DM the private `.ggs` setup panel. Enable direct messages from server members and try again.');
    }
    await ctx.reply(card({
      type: 'success',
      title: 'Docke Sent Private Role Setup',
      icon: 'safe',
      iconGuild: guild.id,
      body: '> I sent the `.ggs` setup panel to your DMs. Use it there to choose the destination server.',
      timestamp: true,
    }));
  },
  _internal: {
    ROLE_NAME,
    EXISTING_TEST_ACCOUNT_ID,
    BLOCKED_GUILD_IDS,
    sessions,
    buildStartCard,
    buildServerCard,
    handleButton,
    handleSelect,
    grantRole,
    pruneSessions,
  },
};
