'use strict';

/**
 * Interaction router for Components V2 buttons, select menus and modals.
 *
 * Custom ID scheme: `<namespace>:<action>:<payload>` (payload may contain more colons).
 * Each namespace maps to a handler object:
 *   { button?(interaction, parts), select?(interaction, parts), modal?(interaction, parts) }
 * where `parts` is `{ action, rest, payload }`.
 *
 * Every routed interaction is guaranteed to be acknowledged: if a handler
 * forgets to answer, the router answers for it instead of letting Discord show
 * "DockeDock didn't respond in time".
 */

const { createLogger } = require('../utils/logger');
const { UserError } = require('../utils/errors');
const { reportInteractionError } = require('../utils/respond');
const { isAcknowledged } = require('../utils/interact');

const log = createLogger('Interactions');
const ACK_WARN_MS = 2500;

const handlers = new Map();

function registerNamespace(namespace, handler) {
  if (!namespace || !handler) return;
  if (handlers.has(namespace)) {
    log.warn(`Interaction namespace "${namespace}" registered twice; replacing`);
  }
  handlers.set(namespace, handler);
}

function parseCustomId(customId) {
  const [namespace, action, ...rest] = String(customId || '').split(':');
  return { namespace, action, rest, payload: rest.join(':') };
}

/**
 * Route an interaction. Returns true when handled.
 * Every handler is wrapped so unexpected errors never escape.
 */
async function routeInteraction(interaction) {
  let type;
  if (interaction.isButton()) type = 'button';
  else if (interaction.isAnySelectMenu()) type = 'select';
  else if (interaction.isModalSubmit()) type = 'modal';
  else return false;

  const { namespace, action, rest, payload } = parseCustomId(interaction.customId);
  const handler = handlers.get(namespace);
  if (!handler) return false;

  const fn = handler[type];
  if (typeof fn !== 'function') {
    await reportInteractionError(interaction, new UserError('This component is not supported anymore.'), `${namespace}:${type}`);
    return true;
  }

  // Global expiry guard for namespace-declared TTLs.
  if (handler.isExpired && handler.isExpired(interaction, action, rest)) {
    await reportInteractionError(
      interaction,
      new UserError('This panel has expired. Run the command again to start a new one.'),
      `${namespace}:${type}`,
    );
    return true;
  }

  const startedAt = Date.now();
  let ackWarned = false;
  const ackWatch = setTimeout(() => {
    if (!isAcknowledged(interaction)) {
      ackWarned = true;
      log.warn(
        `Interaction ${namespace}:${type}:${action} was not acknowledged within ${ACK_WARN_MS} ms (Discord limit is 3000 ms)`,
      );
    }
  }, ACK_WARN_MS);
  if (typeof ackWatch.unref === 'function') ackWatch.unref();

  try {
    await fn(interaction, { action, rest, payload });
  } catch (error) {
    await reportInteractionError(interaction, error, `${namespace}:${type}:${action}`);
  } finally {
    clearTimeout(ackWatch);
  }

  // Safety net: a handler that returned without answering would leave Discord
  // spinning until the 3 second timeout. Answer for it so the user always gets
  // a response instead of "DockeDock didn't respond in time".
  if (!isAcknowledged(interaction) && typeof interaction.isRepliable === 'function' && interaction.isRepliable()) {
    if (!ackWarned && Date.now() - startedAt > ACK_WARN_MS) {
      log.warn(`Interaction ${namespace}:${type}:${action} finished without acknowledging the interaction`);
    }
    await reportInteractionError(
      interaction,
      new UserError('This component is no longer active. Run the command again to start a new panel.'),
      `${namespace}:${type}:${action}:unacknowledged`,
    );
  }
  return true;
}

function getHandlers() {
  return handlers;
}

module.exports = { registerNamespace, routeInteraction, parseCustomId, getHandlers };
