'use strict';

/**
 * DockeDock thinking / presence system.
 *
 * While longer operations run the bot cycles through branded presence states.
 * Presence is reference-counted so concurrent operations never overwrite each
 * other incorrectly: the last operation to finish restores the idle presence.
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

const IDLE_PRESENCE_TEXT = 'DockeDock Ready';

let clientRef = null;
let activeOperations = 0;
let cycleTimer = null;
let stateIndex = 0;

function applyPresence(text, status = 'online') {
  if (!clientRef || !clientRef.user) return;
  try {
    clientRef.user.setPresence({
      status,
      activities: [{ name: text, type: ActivityType.Playing }],
    });
  } catch (error) {
    log.debug('Presence update failed', error);
  }
}

function setClient(client) {
  clientRef = client;
}

function startCycling() {
  if (cycleTimer) return;
  cycleTimer = setInterval(() => {
    if (activeOperations <= 0) return;
    stateIndex = (stateIndex + 1) % THINKING_STATES.length;
    applyPresence(THINKING_STATES[stateIndex]);
  }, 2500);
  if (typeof cycleTimer.unref === 'function') cycleTimer.unref();
}

function stopCycling() {
  if (!cycleTimer) return;
  clearInterval(cycleTimer);
  cycleTimer = null;
}

/** Begin a thinking operation. Returns a release function (idempotent). */
function beginThinking(label = '') {
  activeOperations += 1;
  stateIndex = 0;
  applyPresence(THINKING_STATES[0]);
  startCycling();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeOperations = Math.max(0, activeOperations - 1);
    if (activeOperations === 0) {
      stopCycling();
      restoreIdlePresence();
    }
    void label;
  };
}

function restoreIdlePresence() {
  applyPresence(IDLE_PRESENCE_TEXT);
}

function getActiveCount() {
  return activeOperations;
}

module.exports = {
  THINKING_STATES,
  IDLE_PRESENCE_TEXT,
  setClient,
  beginThinking,
  restoreIdlePresence,
  getActiveCount,
};
