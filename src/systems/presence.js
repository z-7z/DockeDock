'use strict';

/**
 * DockeDock presence system (v1.5).
 *
 * The bot status rotates between three short idle texts — the old
 * "Working In Your Job / Run In: N" pair was replaced by clearer, friendlier
 * lines that also advertise the official server:
 *
 *   1. "Docke On Duty • Keeping Your Server Safe"   (guard phase)
 *   2. "Docke Guarding 3 Servers"                   (server count, pluralised)
 *   3. "Official Server: dsc.gg/dockedock"          (official link)
 *
 * Thinking text ("Docke Think..") is NEVER shown in the bot status: with many
 * servers and frequent commands the status would flicker and hit Discord's
 * presence rate limit. Thinking feedback lives in the command's card instead
 * (see systems/commands.js).
 *
 * Discord allows 5 gateway presence updates per 60 seconds. The three phases
 * (20 s + 25 s + 15 s = 60 s) stay inside that window, and updates also go
 * through a sliding-window limiter; if the window is full the newest text is
 * deferred.
 */

const { ActivityType } = require('discord.js');
const { createLogger } = require('../utils/logger');
const { OFFICIAL_INVITE_LABEL } = require('../utils/links');

const log = createLogger('Presence');

const CUSTOM_STATUS_NAME = 'Custom Status';

// Phase texts. The first two keep the legacy names so older imports still work.
const IDLE_WORKING_TEXT = 'Docke On Duty • Keeping Your Server Safe';
const IDLE_SERVERS_PREFIX = 'Docke Guarding ';
const IDLE_OFFICIAL_TEXT = `Official Server: ${OFFICIAL_INVITE_LABEL}`;

// Phase durations (total 60 s = 3 updates per minute, inside Discord's 5/60 s).
const IDLE_WORKING_MS = 20 * 1000;
const IDLE_SERVERS_MS = 25 * 1000;
const IDLE_OFFICIAL_MS = 15 * 1000;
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

function serversText(count = serverCount()) {
  return `${IDLE_SERVERS_PREFIX}${count} Server${count === 1 ? '' : 's'}`;
}

/** All idle texts in rotation order (pure; used by tests and diagnostics). */
function idlePhases() {
  return [
    { key: 'duty', text: IDLE_WORKING_TEXT, ms: IDLE_WORKING_MS },
    { key: 'servers', text: serversText(), ms: IDLE_SERVERS_MS },
    { key: 'official', text: IDLE_OFFICIAL_TEXT, ms: IDLE_OFFICIAL_MS },
  ];
}

function idlePhase(index = idleIndex) {
  const phases = idlePhases();
  return phases[((index % phases.length) + phases.length) % phases.length];
}

function idleText() {
  return idlePhase(idleIndex).text;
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

function phaseCount() {
  return idlePhases().length;
}

function scheduleIdle() {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  const delay = idlePhase(idleIndex).ms;
  idleTimer = setTimeout(() => {
    idleTimer = null;
    idleIndex = (idleIndex + 1) % phaseCount();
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

/** Start the idle rotation from the first phase (Docke On Duty). */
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
  IDLE_OFFICIAL_TEXT,
  CUSTOM_STATUS_NAME,
  IDLE_WORKING_MS,
  IDLE_SERVERS_MS,
  IDLE_OFFICIAL_MS,
  RATE_WINDOW_MS,
  RATE_MAX_UPDATES,
  setClient,
  restoreIdlePresence,
  refreshIdlePresence,
  resetIdlePhase,
  idleText,
  idlePhases,
  idlePhase,
  serversText,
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
