'use strict';

/**
 * Interaction router for Components V2 buttons, select menus and modals.
 *
 * Custom ID scheme: `<namespace>:<action>:<payload>` (payload may contain more colons).
 * Each namespace maps to a handler object:
 *   { button?(interaction, parts), select?(interaction, parts), modal?(interaction, parts) }
 */

const { createLogger } = require('../utils/logger');
const { UserError } = require('../utils/errors');
const { reportInteractionError } = require('../utils/respond');

const log = createLogger('Interactions');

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

  try {
    await fn(interaction, { action, rest, payload });
  } catch (error) {
    await reportInteractionError(interaction, error, `${namespace}:${type}:${action}`);
  }
  return true;
}

function getHandlers() {
  return handlers;
}

module.exports = { registerNamespace, routeInteraction, parseCustomId, getHandlers };
