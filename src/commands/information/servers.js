'use strict';

const { PermissionFlagsBits } = require('discord.js');
const config = require('../../config');
const { UserError } = require('../../utils/errors');
const { card, escapeText, payloadFromCard } = require('../../utils/ui');

const PAGE_SIZE = 10;
const INVITE_MAX_AGE_SECONDS = 24 * 60 * 60;
const INVITE_CACHE_MS = 5 * 60 * 1000;
const inviteCache = new Map();

function inviteIsUsable(invite) {
  if (!invite?.code) return false;
  const expiry = invite.expiresTimestamp ?? invite.expiresAt?.getTime?.() ?? null;
  if (expiry !== null && expiry <= Date.now()) return false;
  if (invite.maxUses > 0 && (invite.uses || 0) >= invite.maxUses) return false;
  return true;
}

function inviteResult(code, generated = false, expiresAt = null) {
  if (!code) return null;
  return { url: `https://discord.gg/${code}`, generated, expiresAt };
}

async function findGuildInvite(guild) {
  if (guild.vanityURLCode) return inviteResult(guild.vanityURLCode);

  const cached = inviteCache.get(guild.id);
  if (cached && cached.cacheUntil > Date.now() && (!cached.expiresAt || cached.expiresAt > Date.now())) {
    return cached.result;
  }
  inviteCache.delete(guild.id);

  const botMember = guild.members?.me;
  const canManageGuild = Boolean(botMember?.permissions?.has?.(PermissionFlagsBits.ManageGuild));
  if (canManageGuild && typeof guild.invites?.fetch === 'function') {
    try {
      const existingInvites = await guild.invites.fetch();
      const existing = [...existingInvites.values()].find(inviteIsUsable);
      if (existing) {
        const expiresAt = existing.expiresTimestamp ?? existing.expiresAt?.getTime?.() ?? null;
        const result = inviteResult(existing.code, false, expiresAt);
        inviteCache.set(guild.id, { result, expiresAt, cacheUntil: Date.now() + INVITE_CACHE_MS });
        return result;
      }
    } catch {
      // Fall back to making a short-lived invite in a channel the bot can use.
    }
  }

  if (!botMember || typeof guild.channels?.cache?.values !== 'function') return null;
  for (const channel of guild.channels.cache.values()) {
    if (typeof channel.createInvite !== 'function' || typeof channel.permissionsFor !== 'function') continue;
    try {
      const botPermissions = channel.permissionsFor(botMember);
      const everyonePermissions = guild.roles?.everyone ? channel.permissionsFor(guild.roles.everyone) : null;
      if (!botPermissions?.has?.(PermissionFlagsBits.CreateInstantInvite)) continue;
      if (everyonePermissions && !everyonePermissions.has(PermissionFlagsBits.ViewChannel)) continue;
      const invite = await channel.createInvite({
        maxAge: INVITE_MAX_AGE_SECONDS,
        maxUses: 0,
        unique: false,
      });
      const expiresAt = invite.expiresTimestamp ?? Date.now() + INVITE_MAX_AGE_SECONDS * 1000;
      const result = inviteResult(invite.code, true, expiresAt);
      inviteCache.set(guild.id, { result, expiresAt, cacheUntil: Date.now() + INVITE_CACHE_MS });
      return result;
    } catch {
      // Try the next public channel that allows invite creation.
    }
  }
  return null;
}

function buildServersCard(guilds, page, totalPages, inviteByGuild = new Map()) {
  const start = (page - 1) * PAGE_SIZE;
  const lines = guilds.slice(start, start + PAGE_SIZE).map((guild, index) => {
    const number = start + index + 1;
    const members = Number.isFinite(guild.memberCount) ? guild.memberCount.toLocaleString() : 'unknown';
    const invite = inviteByGuild.get(guild.id);
    const link = invite
      ? `[Join server](${invite.url})${invite.generated ? ' · expires in 24h' : ''}`
      : 'Invite unavailable (bot needs invite permission in a public channel)';
    return `**${number}. ${escapeText(guild.name || 'Unnamed server', 90)}** · ${members} members · \`${guild.id}\`\n${link}`;
  });
  return card({
    type: 'info',
    title: 'Docke Bot Servers',
    icon: 'stats',
    body: `> The bot is currently in **${guilds.length.toLocaleString()} servers**.\n\n${lines.join('\n') || 'No servers found.'}`,
    blocks: [`Page **${page}/${totalPages}** · Next page: \`.servers ${page < totalPages ? page + 1 : 1}\`.`],
    timestamp: true,
  });
}

module.exports = {
  name: 'servers',
  category: 'Information',
  description: 'Bot owner only. Privately list joined servers and available invite links.',
  usage: '.servers [page]',
  cooldown: 3,
  async execute(ctx) {
    const userId = ctx.author?.id || ctx.member?.id;
    if (!config.ownerId || userId !== config.ownerId) {
      throw new UserError('Only the configured bot owner can use `.servers`.');
    }
    const guildCache = ctx.client?.guilds?.cache;
    if (!guildCache || typeof guildCache.values !== 'function') {
      throw new UserError('I could not read the server list right now.');
    }

    const guilds = [...guildCache.values()].sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
    const totalPages = Math.max(1, Math.ceil(guilds.length / PAGE_SIZE));
    const requestedPage = ctx.args?.[0] === undefined ? 1 : Number(ctx.args[0]);
    if (!Number.isInteger(requestedPage) || requestedPage < 1 || requestedPage > totalPages || ctx.args?.length > 1) {
      throw new UserError(`Choose a page from **1** to **${totalPages}**.\n\n**Usage**\n\`.servers [page]\``);
    }

    const pageGuilds = guilds.slice((requestedPage - 1) * PAGE_SIZE, requestedPage * PAGE_SIZE);
    const inviteByGuild = new Map();
    for (const guild of pageGuilds) {
      const invite = await findGuildInvite(guild);
      if (invite) inviteByGuild.set(guild.id, invite);
    }

    try {
      await ctx.author.send(payloadFromCard(buildServersCard(guilds, requestedPage, totalPages, inviteByGuild)));
    } catch {
      throw new UserError('I could not DM you the server list. Enable direct messages from server members, then try again.');
    }

    await ctx.reply(card({
      type: 'success',
      title: 'Docke Sent Server List',
      icon: 'safe',
      iconGuild: ctx.guild?.id,
      body: `> I privately sent you page **${requestedPage}/${totalPages}** of the server list. Total: **${guilds.length.toLocaleString()} servers**.`,
      timestamp: true,
    }));
  },
  buildServersCard,
  findGuildInvite,
  PAGE_SIZE,
  INVITE_MAX_AGE_SECONDS,
  _internal: { inviteCache, inviteIsUsable },
};
