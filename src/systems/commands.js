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
const { UserError, friendlyDiscordError } = require('../utils/errors');
const { replyCard, editCard, reportCommandError } = require('../utils/respond');
const { card, errorCard, thinkingCard, payloadFromCard } = require('../utils/ui');
const { getPrefix } = require('./settings');
const { hasPermission } = require('../utils/discord');
const { isBotOwner } = require('../utils/owners');
const { PermissionFlagsBits } = require('discord.js');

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
  return isBotOwner(userId);
}

/**
 * v1.7: build the small "Usage: `.cmd ...`" line shown on error cards.
 * Returns undefined when the command has no usage or the error already
 * contains it (avoids repeating the same instruction twice).
 */
function usageHint(command, prefix, errorBody) {
  const usage = command?.usage ? String(command.usage).trim() : '';
  if (!usage) return undefined;
  const text = String(errorBody || '');
  if (text.includes(usage) || /\busage\b/i.test(text)) return undefined;
  return `-# Usage: \`${usage.replace(/`/g, '')}\``;
}

/**
 * Handle an incoming prefix message.
 * Returns true when the message was handled as a command.
 */
async function handleMessage(message, client) {
  if (!message || !message.guild) return false;
  if (message.author?.bot || message.webhookId) return false;
  if (message.system) return false;

  // discord.js emits messageCreate with only the message, so a passed client
  // may be undefined. Always resolve the real client from the message itself.
  const resolvedClient = client || message.client || message.guild?.client || null;
  if (!resolvedClient) return false;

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
    const hint = usageHint(command, prefix, '');
    await replyCard(
      message,
      errorCard('You need the **Administrator** permission to use this command.', 'Docke Error', {
        blocks: hint ? [hint] : undefined,
      }),
    );
    return true;
  }
  for (const flagName of command.permissions) {
    const flag = PermissionFlagsBits[flagName];
    if (flag === undefined) continue;
    if (!hasPermission(member, flag)) {
      const pretty = flagName.replace(/([a-z])([A-Z])/g, '$1 $2');
      const hint = usageHint(command, prefix, '');
      await replyCard(
        message,
        errorCard(`You need the **${pretty}** permission to use this command.`, 'Docke Error', {
          blocks: hint ? [hint] : undefined,
        }),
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
      const hint = usageHint(command, prefix, '');
      await replyCard(
        message,
        errorCard(`I am missing required permissions: **${pretty}**.`, 'Docke Error', {
          blocks: hint ? [hint] : undefined,
        }),
      );
      return true;
    }
  }

  // Cooldown check (owner bypasses cooldowns).
  if (!isOwner(message.author.id)) {
    const remaining = checkCooldown(command, message.author.id);
    if (remaining > 0) {
      const hint = usageHint(command, prefix, '');
      await replyCard(
        message,
        errorCard(`This command is on cooldown. Try again in **${remaining}s**.`, 'Docke Error', {
          blocks: hint ? [hint] : undefined,
        }),
      );
      return true;
    }
  }

  // Thinking feedback lives in the card, never in the bot status: reply with a
  // temporary "Docke Think.." card, then edit that same message with the
  // command result (or with the error card). One message per command.
  let thinkingMessage = null;
  let finalized = false;
  try {
    thinkingMessage = await message.reply(payloadFromCard(thinkingCard(command.name, prefix)));
  } catch (error) {
    log.debug('Could not send the thinking card', error);
    thinkingMessage = null;
  }

  /** Edit the thinking card with the final card (falls back to a new reply). */
  const finalize = async cardOrCards => {
    if (finalized) return null;
    finalized = true;
    if (thinkingMessage) {
      try {
        return await editCard(thinkingMessage, cardOrCards);
      } catch (error) {
        log.debug('Could not edit the thinking card; sending a new reply', error);
      }
    }
    return replyCard(message, cardOrCards);
  };

  const ctx = {
    client: resolvedClient,
    message,
    guild: message.guild,
    member,
    channel: message.channel,
    author: message.author,
    prefix,
    command,
    rawArgs,
    args: rawArgs.length ? rawArgs.split(/\s+/) : [],
    thinkingMessage,
    // First reply edits the thinking card in place; any further reply in the
    // same command is sent as a normal new message.
    reply: async (cardOrCards, options = {}) => {
      if (!finalized) return finalize(cardOrCards);
      return replyCard(message, cardOrCards, options);
    },
    isOwner: isOwner(message.author.id),
  };

  try {
    await command.execute(ctx);
  } catch (error) {
    const isUser = error instanceof UserError;
    if (!isUser) log.error(`Command failed (${command.name})`, error);
    else log.info(`User error in command (${command.name})`, { message: error.message });
    const title = isUser ? error.title : undefined;
    const body = isUser ? error.message : friendlyDiscordError(error);
    // v1.7: a usage hint is appended to error cards when the command declares one
    // and the error message does not already explain the usage itself.
    const usage = usageHint(command, prefix, body);
    const errorBuilt = errorCard(body, title, {
      timestamp: true,
      blocks: usage ? [usage] : undefined,
    });
    try {
      if (!finalized) {
        finalized = true;
        if (thinkingMessage) {
          await editCard(thinkingMessage, errorBuilt);
        } else {
          await reportCommandError(message, error, command.name);
        }
      }
    } catch (editError) {
      log.debug('Could not deliver command error card', editError);
    }
  }

  // The command finished without replying (or replied already): make sure the
  // thinking card never stays stuck. A command that completed its work without
  // a reply gets a neutral completion card; a failed one was finalized above.
  if (!finalized && thinkingMessage) {
    try {
      await editCard(
        thinkingMessage,
        card({
          type: 'success',
          title: 'Docke Done',
          body: '> The command finished successfully.',
          timestamp: true,
        }),
      );
    } catch (error) {
      log.debug('Could not finalize the thinking card', error);
    }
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
