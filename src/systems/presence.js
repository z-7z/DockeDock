'use strict';

/**
 * DockeDock presence system.
 *
 * The bot's status only ever rotates between two idle texts:
 *   "Docke Working In Your Job"  ->  "Docke Run In: <server count>"
 *
 * Thinking text ("Docke Think..") is NOT shown in the bot status: with many
 * servers and frequent commands the status would flicker and hit Discord's
 * presence rate limit. Thinking feedback is shown in the command's card
 * instead (see systems/commands.js) and the card is edited with the result.
 *
 * Discord allows 5 gateway presence updates per 60 seconds. Updates go through
 * a sliding-window limiter; if the window is full the newest text is deferred.
 */

const { ActivityType } = require('discord.js');
const { createLogger } = require('../utils/logger');

const log = createLogger('Presence');

const IDLE_WORKING_TEXT = 'Docke Working In Your Job';
const IDLE_SERVERS_PREFIX = 'Docke Run In: ';
const CUSTOM_STATUS_NAME = 'Custom Status';

// Idle phases: "Working In Your Job" briefly, then the server count for a while.
const IDLE_WORKING_MS = 8 * 1000;
const IDLE_SERVERS_MS = 22 * 1000;
const RATE_WINDOW_MS = 60 * 1000;
const RATE_MAX_UPDATES = 5;

let clientRef = null;
let idleTimer = null;
let idleIndex = 0;

// Rate limiting / scheduling state
let sentTimestamps = [];
let pendingText = null;
let pendingTimer = null;
let lastSentText = null;

function serverCount() {
  try {
    return clientRef?.guilds?.cache?.size ?? 0;
  } catch {
    return 0;
  }
}

function idleText() {
  if (idleIndex % 2 === 0) return IDLE_WORKING_TEXT;
  return `${IDLE_SERVERS_PREFIX}${serverCount()}`;
}

/** Send one presence update right now. Never throws. */
function sendPresence(text) {
  if (!clientRef || !clientRef.user) return;
  lastSentText = text;
  try {
    clientRef.user.setPresence({
      status: 'online',
      activities: [{ name: CUSTOM_STATUS_NAME, state: text, type: ActivityType.Custom }],
    });
  } catch (error) {
    log.debug('Presence update failed', String(error?.message || error));
  }
}

function pruneWindow(now) {
  sentTimestamps = sentTimestamps.filter(ts => now - ts < RATE_WINDOW_MS);
}

function windowWait(now) {
  pruneWindow(now);
  if (sentTimestamps.length < RATE_MAX_UPDATES) return 0;
  const oldest = sentTimestamps[0];
  return Math.max(0, oldest + RATE_WINDOW_MS - now);
}

/** Queue a presence text. The newest requested text always wins. */
function applyCustomStatus(text) {
  // Skip identical updates so we never waste a rate-limit slot.
  if (text === lastSentText && pendingText === null) return;
  pendingText = text;
  flushPresence();
}

function flushPresence() {
  if (pendingText === null) return;
  const now = Date.now();
  const wait = windowWait(now);
  if (wait <= 0) {
    if (pendingTimer) {
      clearTimeout(pendingTimer);
      pendingTimer = null;
    }
    const text = pendingText;
    pendingText = null;
    sentTimestamps.push(now);
    sendPresence(text);
    return;
  }
  if (pendingTimer) return; // existing timer will pick up the newest pendingText
  pendingTimer = setTimeout(() => {
    pendingTimer = null;
    flushPresence();
  }, wait);
  if (typeof pendingTimer.unref === 'function') pendingTimer.unref();
}

function setClient(client) {
  clientRef = client;
}

// ------------------------------------------------------------ idle rotation

function scheduleIdle() {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  const delay = idleIndex % 2 === 0 ? IDLE_WORKING_MS : IDLE_SERVERS_MS;
  idleTimer = setTimeout(() => {
    idleTimer = null;
    idleIndex = (idleIndex + 1) % 2;
    applyCustomStatus(idleText());
    scheduleIdle();
  }, delay);
  if (typeof idleTimer.unref === 'function') idleTimer.unref();
}

function stopIdleRotation() {
  if (!idleTimer) return;
  clearTimeout(idleTimer);
  idleTimer = null;
}

function restoreIdlePresence() {
  applyCustomStatus(idleText());
  scheduleIdle();
}

/** Start the idle rotation from the "Docke Working In Your Job" phase. */
function resetIdlePhase() {
  idleIndex = 0;
  stopIdleRotation();
}

/** Re-apply the current idle text (used when the server count changes). */
function refreshIdlePresence() {
  applyCustomStatus(idleText());
}

function getCurrentIdleText() {
  return idleText();
}

module.exports = {
  IDLE_WORKING_TEXT,
  IDLE_SERVERS_PREFIX,
  CUSTOM_STATUS_NAME,
  IDLE_WORKING_MS,
  IDLE_SERVERS_MS,
  RATE_WINDOW_MS,
  RATE_MAX_UPDATES,
  setClient,
  restoreIdlePresence,
  refreshIdlePresence,
  resetIdlePhase,
  idleText,
  getCurrentIdleText,
  _internal: {
    sendPresence,
    applyCustomStatus,
    flushPresence,
    stopIdleRotation,
    windowWait,
    setSentTimestamps(list) {
      sentTimestamps = Array.isArray(list) ? [...list] : [];
    },
    getSentTimestamps() {
      return [...sentTimestamps];
    },
    reset() {
      idleIndex = 0;
      sentTimestamps = [];
      pendingText = null;
      lastSentText = null;
      if (pendingTimer) {
        clearTimeout(pendingTimer);
        pendingTimer = null;
      }
      stopIdleRotation();
    },
    setIdleIndex(value) {
      idleIndex = Number(value) || 0;
    },
  },
};
