'use strict';

/**
 * Prefix command framework.
 * Loads commands from src/commands/<category>/*.js, resolves aliases,
 * enforces cooldowns and permissions, and dispatches execution.
 */

const fs = require('node:fs');
const path = require('node:path');
const config = require('../config');
const { createLogger } = require('../utils/logger');
const { UserError } = require('../utils/errors');
const { replyCard, reportCommandError } = require('../utils/respond');
const { errorCard } = require('../utils/ui');
const { getPrefix } = require('./settings');
const { hasPermission } = require('../utils/discord');
const { PermissionFlagsBits } = require('discord.js');
const { beginThinking } = require('./presence');

const log = createLogger('Commands');

const CATEGORY_ORDER = ['Moderation', 'Roles', 'Protection', 'Information', 'Utility', 'Server Management', 'Fun'];

const commands = new Map(); // name -> command
const aliases = new Map(); // alias -> name
const cooldowns = new Map(); // `${name}:${userId}` -> expiresAt

function loadCommands(rootDir) {
  commands.clear();
  aliases.clear();
  const base = rootDir || path.join(__dirname, '..', 'commands');
  if (!fs.existsSync(base)) {
    log.warn('Commands directory not found', { base });
    return;
  }
  const categoryDirs = fs.readdirSync(base, { withFileTypes: true }).filter(d => d.isDirectory());
  for (const dir of categoryDirs) {
    const categoryPath = path.join(base, dir.name);
    const files = fs.readdirSync(categoryPath).filter(f => f.endsWith('.js'));
    for (const file of files) {
      const fullPath = path.join(categoryPath, file);
      try {
          const command = require(fullPath);
        registerCommand(command, fullPath);
      } catch (error) {
        log.error(`Failed to load command file ${file}`, error);
      }
    }
  }
  log.info(`Loaded ${commands.size} commands`, { aliases: aliases.size });
}

function registerCommand(command, source = '') {
  if (!command || typeof command.name !== 'string' || typeof command.execute !== 'function') {
    log.warn('Skipping invalid command module', { source });
    return;
  }
  const name = command.name.toLowerCase();
  command.name = name;
  command.category = CATEGORY_ORDER.includes(command.category) ? command.category : 'Utility';
  command.enabled = command.enabled !== false;
  command.aliases = Array.isArray(command.aliases) ? command.aliases.map(a => String(a).toLowerCase()) : [];
  command.cooldown = typeof command.cooldown === 'number' && command.cooldown >= 0 ? command.cooldown : 3;
  command.permissions = Array.isArray(command.permissions) ? command.permissions : [];
  command.botPermissions = Array.isArray(command.botPermissions) ? command.botPermissions : [];
  commands.set(name, command);
  for (const alias of command.aliases) {
    if (!alias || alias === name) continue;
    if (aliases.has(alias) || commands.has(alias)) {
      log.warn(`Alias "${alias}" for ${name} conflicts with an existing command; ignoring`);
      continue;
    }
    aliases.set(alias, name);
  }
}

function getCommands() {
  return commands;
}

function getCommand(name) {
  const key = String(name || '').toLowerCase();
  if (commands.has(key)) return commands.get(key);
  const target = aliases.get(key);
  if (target) return commands.get(target) || null;
  return null;
}

function getCommandsByCategory() {
  const grouped = new Map();
  for (const cat of CATEGORY_ORDER) grouped.set(cat, []);
  for (const command of commands.values()) {
    if (!command.enabled) continue;
    if (!grouped.has(command.category)) grouped.set(command.category, []);
    grouped.get(command.category).push(command);
  }
  for (const list of grouped.values()) list.sort((a, b) => a.name.localeCompare(b.name));
  return grouped;
}

function getCategoryOrder() {
  return CATEGORY_ORDER;
}

function checkCooldown(command, userId) {
  const key = `${command.name}:${userId}`;
  const now = Date.now();
  const expiresAt = cooldowns.get(key);
  if (expiresAt && expiresAt > now) {
    return Math.ceil((expiresAt - now) / 1000);
  }
  if (command.cooldown > 0) cooldowns.set(key, now + command.cooldown * 1000);
  // Cleanup stale entries occasionally.
  if (cooldowns.size > 2000) {
    for (const [k, v] of cooldowns) {
      if (v <= now) cooldowns.delete(k);
    }
  }
  return 0;
}

function isOwner(userId) {
  return Boolean(config.ownerId && config.ownerId === userId);
}

/**
 * Handle an incoming prefix message.
 * Returns true when the message was handled as a command.
 */
async function handleMessage(message, client) {
  if (!message || !message.guild) return false;
  if (message.author?.bot || message.webhookId) return false;
  if (message.system) return false;

  const content = message.content || '';
  const prefix = getPrefix(message.guild.id, config.prefix);
  if (!prefix || !content.startsWith(prefix)) return false;

  const withoutPrefix = content.slice(prefix.length);
  if (!withoutPrefix.trim()) return false;

  const nameMatch = withoutPrefix.match(/^(\S+)(?:\s+([\s\S]*))?$/);
  if (!nameMatch) return false;
  const rawName = nameMatch[1];
  const rawArgs = (nameMatch[2] || '').trim();

  const command = getCommand(rawName);
  if (!command) {
    // Unknown command: stay silent to avoid noise in chat.
    return false;
  }

  if (!command.enabled) return false;

  const member = message.member;
  if (!member) return false;

  // Invoker permission check.
  if (command.adminOnly && !hasPermission(member, PermissionFlagsBits.Administrator)) {
    await replyCard(
      message,
      errorCard('You need the **Administrator** permission to use this command.', 'Docke Error'),
    );
    return true;
  }
  for (const flagName of command.permissions) {
    const flag = PermissionFlagsBits[flagName];
    if (flag === undefined) continue;
    if (!hasPermission(member, flag)) {
      const pretty = flagName.replace(/([a-z])([A-Z])/g, '$1 $2');
      await replyCard(
        message,
        errorCard(`You need the **${pretty}** permission to use this command.`, 'Docke Error'),
      );
      return true;
    }
  }

  // Bot permission check (guild-level knowledge is approximate but useful).
  const me = message.guild.members.me;
  if (me && command.botPermissions.length) {
    const missing = command.botPermissions.filter(flagName => {
      const flag = PermissionFlagsBits[flagName];
      return flag !== undefined && !hasPermission(me, flag);
    });
    if (missing.length) {
      const pretty = missing.map(f => f.replace(/([a-z])([A-Z])/g, '$1 $2')).join(', ');
      await replyCard(
        message,
        errorCard(`I am missing required permissions: **${pretty}**.`, 'Docke Error'),
      );
      return true;
    }
  }

  // Cooldown check (owner bypasses cooldowns).
  if (!isOwner(message.author.id)) {
    const remaining = checkCooldown(command, message.author.id);
    if (remaining > 0) {
      await replyCard(
        message,
        errorCard(`This command is on cooldown. Try again in **${remaining}s**.`, 'Docke Error'),
      );
      return true;
    }
  }

  const ctx = {
    client,
    message,
    guild: message.guild,
    member,
    channel: message.channel,
    author: message.author,
    prefix,
    command,
    rawArgs,
    args: rawArgs.length ? rawArgs.split(/\s+/) : [],
    reply: (cardOrCards, options = {}) => replyCard(message, cardOrCards, options),
    beginThinking: () => beginThinking(command.name),
    isOwner: isOwner(message.author.id),
  };

  // Every command shows the thinking presence while it runs so the bot feels
  // responsive and alive (Docke Think.. -> Docke Processing.. -> ...).
  const releaseThinking = beginThinking(command.name);
  try {
    await command.execute(ctx);
  } catch (error) {
    if (error instanceof UserError) {
      if (error.expose) {
        await reportCommandError(message, error, command.name).catch(() => {});
      }
    } else {
      await reportCommandError(message, error, command.name);
    }
  } finally {
    releaseThinking();
  }
  return true;
}

module.exports = {
  CATEGORY_ORDER,
  loadCommands,
  registerCommand,
  getCommands,
  getCommand,
  getCommandsByCategory,
  getCategoryOrder,
  handleMessage,
  isOwner,
  cooldowns,
};
