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
const { createWatchdog } = require('./src/systems/keepalive');

// Systems register their interaction namespaces when the module is required.
require('./src/systems/cleanup');
require('./src/systems/rolemgr');
require('./src/systems/nsfw');
require('./src/systems/traps');
require('./src/systems/say');
require('./src/systems/giveaway');
require('./src/systems/polls');
const tickets = require('./src/systems/tickets');

const log = createLogger('DockeDock');

function fatal(message) {
  log.error(message);
  // eslint-disable-next-line no-console
  console.error(`\nDockeDock cannot start: ${message}\n`);
  process.exitCode = 1;
}

function buildClient() {
  return new Client({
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
      activities: [{ name: 'Custom Status', state: 'Docke On Duty • Keeping Your Server Safe', type: ActivityType.Custom }],
    },
    allowedMentions: { parse: [], users: [], roles: [], repliedUser: false },
  });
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

  // Commands and events are registered on every new client so a reconnect
  // keeps all handlers working.
  loadCommands();

  const createClient = () => {
    const client = buildClient();
    setClient(client);
    loadEvents(client);
    return client;
  };

  const initial = createClient();

  // Defensive process-level handlers so one failure never crashes the bot.
  process.on('unhandledRejection', reason => {
    log.error('Unhandled promise rejection', reason instanceof Error ? reason : { reason: String(reason) });
  });
  process.on('uncaughtException', error => {
    log.error('Uncaught exception', error);
  });

  // Watchdog: reconnects on unrecoverable gateway closes or stale connections
  // and exits(1) after repeated failures so Railway can restart the process.
  const watchdog = createWatchdog({
    createClient,
    onClient: client => setClient(client),
    config,
  });
  watchdog.start(initial);

  let shuttingDown = false;
  const shutdown = async signal => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info(`Received ${signal}; shutting down gracefully`);
    try {
      watchdog.stop();
    } catch {
      // ignore
    }
    try {
      await watchdog.client?.destroy();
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

  initial.login(config.token).catch(error => {
    const isAuthError = Boolean(
      error && (error.code === 'TokenInvalid' || error.code === 4004 || /token/i.test(String(error.message || ''))),
    );
    log.error(
      'Discord login failed. Check DISCORD_TOKEN and that privileged intents are enabled in the Developer Portal.',
      {
        name: error?.name || null,
        code: error?.code || null,
        status: error?.status || null,
        authError: isAuthError,
      },
    );
    if (isAuthError) {
      // A wrong token will never succeed: let the host restart/alert instead of looping.
      closeDatabase();
      process.exitCode = 1;
      setTimeout(() => process.exit(1), 500);
      return;
    }
    // Transient failure (network, Discord outage): the watchdog retries with backoff.
    log.warn('Transient login failure; the watchdog will retry automatically');
    watchdog.trigger('initial-login-failed');
  });

}

main();
