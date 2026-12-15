'use strict';

/**
 * DockeDock presence system.
 *
 * Idle (always rotating):
 *   "Docke Working In Your Job"  ->  "Docke Run In: <server count>"  ->  ...
 *
 * While a command or cleanup runs, presence switches to thinking states
 * ("Docke Think..", "Docke Processing..", ...) so users see the bot working,
 * then returns to the idle rotation when the last operation finishes.
 *
 * Discord allows 5 gateway presence updates per 60 seconds. Updates go through
 * a sliding-window limiter; if the window is full the newest text is deferred
 * until a slot opens. Thinking text is kept visible for at least
 * THINK_MIN_VISIBLE_MS so fast commands still show "Docke Think..".
 */

const { ActivityType } = require('discord.js');
const { createLogger } = require('../utils/logger');

const log = createLogger('Presence');

const THINKING_STATES = [
  'Docke Think..',
  'Docke Processing..',
  'Docke Working..',
  'Docke Analyzing..',
  'Docke Almost Done..',
];

const IDLE_WORKING_TEXT = 'Docke Working In Your Job';
const IDLE_SERVERS_PREFIX = 'Docke Run In: ';
const CUSTOM_STATUS_NAME = 'Custom Status';

// Idle phases: "Working In Your Job" is shown briefly, then the server count.
const IDLE_WORKING_MS = 8 * 1000;
const IDLE_SERVERS_MS = 22 * 1000;
const THINK_CYCLE_MS = 20 * 1000; // cycle thinking states slowly
const THINK_MIN_VISIBLE_MS = 2500; // always show "Docke Think.." at least this long
const RATE_WINDOW_MS = 60 * 1000;
const RATE_MAX_UPDATES = 5;

let clientRef = null;
let activeOperations = 0;
let cycleTimer = null;
let idleTimer = null;
let stateIndex = 0;
let idleIndex = 0;

// Rate limiting / scheduling state
let sentTimestamps = [];
let pendingText = null;
let pendingTimer = null;
let thinkingSince = 0;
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

// ------------------------------------------------------------ thinking cycle

function startCycling() {
  if (cycleTimer) return;
  cycleTimer = setInterval(() => {
    if (activeOperations <= 0) return;
    stateIndex = (stateIndex + 1) % THINKING_STATES.length;
    applyCustomStatus(THINKING_STATES[stateIndex]);
  }, THINK_CYCLE_MS);
  if (typeof cycleTimer.unref === 'function') cycleTimer.unref();
}

function stopCycling() {
  if (!cycleTimer) return;
  clearInterval(cycleTimer);
  cycleTimer = null;
}

/** Begin a thinking operation. Returns a release function (idempotent). */
function beginThinking(label = '') {
  const wasIdle = activeOperations === 0;
  activeOperations += 1;
  stopIdleRotation();
  if (wasIdle) {
    stateIndex = 0;
    thinkingSince = Date.now();
    applyCustomStatus(THINKING_STATES[0]);
  }
  startCycling();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeOperations = Math.max(0, activeOperations - 1);
    if (activeOperations === 0) {
      stopCycling();
      // Keep "Docke Think.." on screen briefly even for instant commands.
      const elapsed = Date.now() - thinkingSince;
      const wait = Math.max(0, THINK_MIN_VISIBLE_MS - elapsed);
      if (wait > 0) {
        const timer = setTimeout(() => {
          if (activeOperations === 0) restoreIdlePresence();
        }, wait);
        if (typeof timer.unref === 'function') timer.unref();
      } else {
        restoreIdlePresence();
      }
    }
    void label;
  };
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
    if (activeOperations > 0) return;
    idleIndex = (idleIndex + 1) % 2;
    applyCustomStatus(idleText());
    scheduleIdle();
  }, delay);
  if (typeof idleTimer.unref === 'function') idleTimer.unref();
}

function startIdleRotation() {
  if (idleTimer) return;
  scheduleIdle();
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
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
}

function getActiveCount() {
  return activeOperations;
}

function getCurrentIdleText() {
  return idleText();
}

module.exports = {
  THINKING_STATES,
  IDLE_WORKING_TEXT,
  IDLE_SERVERS_PREFIX,
  CUSTOM_STATUS_NAME,
  IDLE_WORKING_MS,
  IDLE_SERVERS_MS,
  THINK_CYCLE_MS,
  THINK_MIN_VISIBLE_MS,
  RATE_WINDOW_MS,
  RATE_MAX_UPDATES,
  setClient,
  beginThinking,
  restoreIdlePresence,
  resetIdlePhase,
  getActiveCount,
  idleText,
  _internal: {
    sendPresence,
    applyCustomStatus,
    flushPresence,
    startIdleRotation,
    stopIdleRotation,
    startCycling,
    stopCycling,
    windowWait,
    setSentTimestamps(list) {
      sentTimestamps = Array.isArray(list) ? [...list] : [];
    },
    getSentTimestamps() {
      return [...sentTimestamps];
    },
    reset() {
      activeOperations = 0;
      stateIndex = 0;
      idleIndex = 0;
      thinkingSince = 0;
      lastSentText = null;
      sentTimestamps = [];
      pendingText = null;
      if (pendingTimer) {
        clearTimeout(pendingTimer);
        pendingTimer = null;
      }
      stopCycling();
      stopIdleRotation();
    },
    setIdleIndex(value) {
      idleIndex = Number(value) || 0;
    },
  },
};
