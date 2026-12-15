'use strict';

/**
 * Connection watchdog for 24/7 hosting.
 *
 * Discord.js automatically resumes transient gateway disconnects, but some
 * close codes (for example AuthenticationFailed 4004 or DisallowedIntents
 * 4014) are unrecoverable: discord.js stops reconnecting and the process sits
 * alive with a dead connection. Railway "On Failure" restart policy does not
 * restart a process that never exits, so the bot would silently go offline.
 *
 * This watchdog watches the client and, when the gateway dies or stops being
 * ready, destroys and recreates the client with exponential backoff. If the
 * connection cannot be restored after several attempts it exits with code 1 so
 * the host can restart the process cleanly.
 */

const { createLogger } = require('../utils/logger');

const log = createLogger('KeepAlive');

const WATCHDOG_INTERVAL_MS = 30 * 1000;
const READY_GRACE_MS = 3 * 60 * 1000; // allow discord.js to resume before forcing a reconnect
const BACKOFF_STEPS_MS = [2000, 5000, 10000, 20000, 40000, 60000];
const MAX_ATTEMPTS_BEFORE_EXIT = 6;

function createWatchdog(options) {
  const {
    createClient,
    onClient,
    config,
    exitProcess = code => process.exit(code),
    timers = { setTimeout, clearTimeout, setInterval, clearInterval },
  } = options || {};

  let current = null;
  let watchdogTimer = null;
  let reconnectTimer = null;
  let reconnecting = false;
  let attempt = 0;
  let lastReadyAt = 0;
  let stopped = false;
  let exiting = false;

  function isReady(client) {
    try {
      return Boolean(client && typeof client.isReady === 'function' && client.isReady());
    } catch {
      return false;
    }
  }

  function markReady() {
    lastReadyAt = Date.now();
    attempt = 0;
  }

  function attach(client) {
    current = client;
    lastReadyAt = Date.now();
    // Unrecoverable close: discord.js will not reconnect on its own.
    client.on('shardDisconnect', (event, shardId) => {
      log.warn('Gateway shard disconnected and will not reconnect automatically', {
        code: event && event.code !== undefined ? event.code : null,
        shardId,
      });
      scheduleReconnect(`shard-disconnect:${event && event.code !== undefined ? event.code : 'unknown'}`);
    });
    client.on('shardReady', () => markReady());
    client.on('shardResume', () => markReady());
    client.on('shardReconnecting', shardId => log.info('Gateway is reconnecting', { shardId }));
  }

  function scheduleReconnect(reason) {
    if (stopped || reconnecting || reconnectTimer) return;
    const delay = BACKOFF_STEPS_MS[Math.min(attempt, BACKOFF_STEPS_MS.length - 1)];
    attempt += 1;
    log.warn('Scheduling client reconnect', { reason, attempt, delayMs: delay });
    reconnectTimer = timers.setTimeout(() => {
      reconnectTimer = null;
      reconnect(reason).catch(error => log.error('Reconnect failed unexpectedly', error));
    }, delay);
  }

  async function reconnect(reason) {
    if (stopped || reconnecting) return;
    reconnecting = true;
    try {
      const previous = current;
      if (previous && typeof previous.destroy === 'function') {
        await previous.destroy().catch(error => log.debug('Old client destroy failed', error));
      }
      const next = createClient();
      if (typeof onClient === 'function') onClient(next);
      attach(next);
      await next.login(config.token);
      log.info('Connection restored', { reason });
      markReady();
    } catch (error) {
      log.error('Reconnect attempt failed', error);
      reconnecting = false;
      if (attempt >= MAX_ATTEMPTS_BEFORE_EXIT) {
        log.error('Reconnect attempts exhausted; exiting so the host can restart the process');
        if (!exiting) {
          exiting = true;
          try {
            exitProcess(1);
          } catch {
            // ignore
          }
        }
        return;
      }
      scheduleReconnect(`retry:${reason}`);
      return;
    } finally {
      reconnecting = false;
    }
  }

  async function check() {
    if (stopped || !current) return;
    if (isReady(current)) {
      markReady();
      return;
    }
    if (reconnecting || reconnectTimer) return;
    if (lastReadyAt > 0 && Date.now() - lastReadyAt < READY_GRACE_MS) return;
    log.warn('Client has not been ready for a while; forcing a reconnect', {
      sinceMs: lastReadyAt > 0 ? Date.now() - lastReadyAt : null,
    });
    scheduleReconnect('not-ready');
  }

  function start(client) {
    attach(client);
    watchdogTimer = timers.setInterval(() => {
      check().catch(error => log.debug('Watchdog check failed', error));
    }, WATCHDOG_INTERVAL_MS);
    if (watchdogTimer && typeof watchdogTimer.unref === 'function') watchdogTimer.unref();
    return api;
  }

  /** Force a reconnect attempt now (used after an initial login failure). */
  function trigger(reason = 'manual') {
    scheduleReconnect(reason);
  }

  function stop() {
    stopped = true;
    if (watchdogTimer) timers.clearInterval(watchdogTimer);
    if (reconnectTimer) timers.clearTimeout(reconnectTimer);
    watchdogTimer = null;
    reconnectTimer = null;
  }

  const api = {
    start,
    stop,
    check,
    trigger,
    get client() {
      return current;
    },
    get attempts() {
      return attempt;
    },
  };

  return api;
}

module.exports = {
  createWatchdog,
  WATCHDOG_INTERVAL_MS,
  READY_GRACE_MS,
  BACKOFF_STEPS_MS,
  MAX_ATTEMPTS_BEFORE_EXIT,
};
