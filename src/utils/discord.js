'use strict';

const { PermissionFlagsBits, ChannelType } = require('discord.js');

/** Resolve a guild member from an ID/mention, fetching if not cached. */
async function resolveMember(guild, userId, { fetch = true } = {}) {
  if (!guild || !userId) return null;
  let member = guild.members.cache.get(userId);
  if (member) return member;
  if (!fetch) return null;
  try {
    member = await guild.members.fetch(userId);
    return member;
  } catch {
    return null;
  }
}

/** Resolve a Discord user globally. */
async function resolveUser(client, userId, { fetch = true } = {}) {
  if (!client || !userId) return null;
  let user = client.users.cache.get(userId);
  if (user) return user;
  if (!fetch) return null;
  try {
    user = await client.users.fetch(userId);
    return user;
  } catch {
    return null;
  }
}

/** Resolve a guild channel, fetching if missing from cache. */
async function resolveChannel(guild, channelId, { fetch = true } = {}) {
  if (!guild || !channelId) return null;
  let channel = guild.channels.cache.get(channelId);
  if (channel) return channel;
  if (!fetch) return null;
  try {
    channel = await guild.channels.fetch(channelId);
    return channel;
  } catch {
    return null;
  }
}

/** Resolve a guild role, refreshing the role list if it is not cached. */
async function resolveRole(guild, roleId, { fetch = true } = {}) {
  if (!guild || !roleId) return null;
  let role = guild.roles.cache.get(roleId);
  if (role) return role;
  if (!fetch) return null;
  try {
    if (typeof guild.roles.fetch === 'function') {
      await guild.roles.fetch();
    }
    role = guild.roles.cache.get(roleId);
    return role || null;
  } catch {
    return null;
  }
}

/** True when the member has the permission (Administrator counts as all). */
function hasPermission(member, flag) {
  if (!member || !member.permissions) return false;
  try {
    return member.permissions.has(flag);
  } catch {
    return false;
  }
}

/** True when the bot member has the permission. */
function botHasPermission(guild, flag) {
  const me = guild?.members?.me;
  if (!me) return false;
  return hasPermission(me, flag);
}

/** True when the bot owns/manages the guild or has the flag. */
function botIsOwner(guild) {
  return Boolean(guild && guild.ownerId && guild.members?.me?.id === guild.ownerId);
}

/**
 * Check whether `actor` can manage `target` by role hierarchy.
 * Guild owner always wins; otherwise actor's highest role must be strictly higher.
 */
function isAbove(actorMember, targetMember) {
  if (!actorMember || !targetMember) return false;
  const guild = actorMember.guild;
  if (actorMember.id === guild.ownerId) return true;
  if (targetMember.id === guild.ownerId) return false;
  return actorMember.roles.highest.comparePositionTo(targetMember.roles.highest) > 0;
}

/** Bot hierarchy check for a member target. */
function botAbove(guild, targetMember) {
  const me = guild?.members?.me;
  if (!me || !targetMember) return false;
  if (me.id === guild.ownerId) return true;
  if (targetMember.id === guild.ownerId) return false;
  return me.roles.highest.comparePositionTo(targetMember.roles.highest) > 0;
}

/**
 * Can the bot manage the given role? (Not @everyone, not managed, below bot's
 * highest role, bot has ManageRoles or is owner.)
 */
function botCanManageRole(guild, role) {
  if (!guild || !role) return false;
  const me = guild.members.me;
  if (!me) return false;
  if (role.id === guild.id) return false; // @everyone
  if (role.managed) return false;
  if (me.id === guild.ownerId) return true;
  if (!hasPermission(me, PermissionFlagsBits.ManageRoles)) return false;
  return me.roles.highest.comparePositionTo(role) > 0;
}

/**
 * Can the acting moderator manage the given role?
 * Owner always; otherwise ManageRoles and role below the moderator's highest.
 */
function memberCanManageRole(member, role) {
  if (!member || !role) return false;
  const guild = member.guild;
  if (role.id === guild.id) return false; // @everyone
  if (role.managed) return false;
  if (member.id === guild.ownerId) return true;
  if (!hasPermission(member, PermissionFlagsBits.ManageRoles)) return false;
  return member.roles.highest.comparePositionTo(role) > 0;
}

/** Channel types we consider "rooms" for cleanup and counts. */
const ROOM_CHANNEL_TYPES = new Set([
  ChannelType.GuildText,
  ChannelType.GuildVoice,
  ChannelType.GuildStageVoice,
  ChannelType.GuildCategory,
  ChannelType.GuildAnnouncement,
  ChannelType.GuildForum,
  ChannelType.GuildMedia,
  ChannelType.GuildDirectory,
]);

const ROOM_LABELS = {
  [ChannelType.GuildText]: 'Text',
  [ChannelType.GuildVoice]: 'Voice',
  [ChannelType.GuildStageVoice]: 'Stage',
  [ChannelType.GuildAnnouncement]: 'Announcement',
  [ChannelType.GuildForum]: 'Forum',
  [ChannelType.GuildMedia]: 'Media',
  [ChannelType.GuildDirectory]: 'Directory',
  [ChannelType.GuildCategory]: 'Category',
};

function channelTypeLabel(type) {
  return ROOM_LABELS[type] || 'Channel';
}

function truncate(text, max = 100) {
  const value = String(text ?? '');
  if (value.length <= max) return value;
  return `${value.slice(0, Math.max(0, max - 3))}...`;
}

/** A safe display name for a channel/role/user. */
function displayName(entity, fallback = 'Unknown') {
  if (!entity) return fallback;
  if (typeof entity.name === 'string' && entity.name.length) return entity.name;
  if (typeof entity.displayName === 'string' && entity.displayName.length) return entity.displayName;
  if (typeof entity.username === 'string' && entity.username.length) return entity.username;
  return fallback;
}

module.exports = {
  resolveMember,
  resolveUser,
  resolveChannel,
  resolveRole,
  hasPermission,
  botHasPermission,
  botIsOwner,
  isAbove,
  botAbove,
  botCanManageRole,
  memberCanManageRole,
  ROOM_CHANNEL_TYPES,
  channelTypeLabel,
  truncate,
  displayName,
};
