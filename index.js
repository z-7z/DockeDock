'use strict';

/**
 * DockeDock entry point.
 *
 * A classic prefix-command Discord system bot for server management,
 * moderation, protection, roles, information and controlled cleanup.
 */

// Load a local .env file first (no-op on Railway where variables are injected).
// This is intentionally the very first require so config sees the values.
const { loadEnvFile } = require('./src/utils/envLoader');
loadEnvFile();

const {
  Client,
  GatewayIntentBits,
  Partials,
  ActivityType,
} = require('discord.js');
const config = require('./src/config');
const { createLogger } = require('./src/utils/logger');
const { initDatabase, closeDatabase } = require('./src/utils/db');
const { loadCommands } = require('./src/systems/commands');
const { loadEvents } = require('./src/utils/eventLoader');
const { setClient } = require('./src/systems/presence');

// Systems register their interaction namespaces when the module is required.
require('./src/systems/cleanup');
require('./src/systems/rolemgr');
require('./src/systems/nsfw');

const log = createLogger('DockeDock');

function fatal(message) {
  log.error(message);
  // eslint-disable-next-line no-console
  console.error(`\nDockeDock cannot start: ${message}\n`);
  process.exitCode = 1;
}

function main() {
  if (!config.token) {
    fatal(
      'DISCORD_TOKEN is missing. Set DISCORD_TOKEN in the environment (Railway Variables or .env) and restart the bot.',
    );
    return;
  }

  // Database first: tables and indexes are created automatically.
  initDatabase(config);

  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMembers, // privileged: join/leave events, anti-raid, join tracking
      GatewayIntentBits.GuildModeration, // bans
      GatewayIntentBits.GuildExpressions, // emoji and sticker events
      GatewayIntentBits.GuildMessages, // messages
      GatewayIntentBits.MessageContent, // privileged: prefix commands and invite/moderation content
    ],
    partials: [Partials.Channel],
    presence: {
      status: 'online',
      activities: [{ name: 'DockeDock Ready', type: ActivityType.Playing }],
    },
    allowedMentions: { parse: [], users: [], roles: [], repliedUser: false },
  });

  setClient(client);

  // Load commands and events once.
  loadCommands();
  loadEvents(client);

  // Defensive process-level handlers so one failure never crashes the bot.
  process.on('unhandledRejection', reason => {
    log.error('Unhandled promise rejection', reason instanceof Error ? reason : { reason: String(reason) });
  });
  process.on('uncaughtException', error => {
    log.error('Uncaught exception', error);
  });

  let shuttingDown = false;
  const shutdown = async signal => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info(`Received ${signal}; shutting down gracefully`);
    try {
      client.destroy();
    } catch (error) {
      log.warn('Failed to destroy Discord client cleanly', error);
    }
    closeDatabase();
    log.info('DockeDock stopped');
    // Give logs a moment to flush, then exit.
    setTimeout(() => process.exit(0), 250);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  client.login(config.token).catch(error => {
    log.error('Discord login failed. Check that DISCORD_TOKEN is valid and the bot has the required privileged intents enabled.', {
      name: error?.name || null,
      code: error?.code || null,
      status: error?.status || null,
    });
    closeDatabase();
    process.exitCode = 1;
    setTimeout(() => process.exit(1), 500);
  });
}

main();
