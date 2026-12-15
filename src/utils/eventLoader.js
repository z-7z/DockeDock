'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createLogger } = require('./logger');

const log = createLogger('Events');

/**
 * Load and register event modules from src/events.
 * Returns a list of registered listeners so they can be tracked for cleanup.
 */
function loadEvents(client, baseDir) {
  const dir = baseDir || path.join(__dirname, '..', 'events');
  const registered = [];
  if (!fs.existsSync(dir)) {
    log.warn('Events directory not found', { dir });
    return registered;
  }
  const files = fs.readdirSync(dir).filter(file => file.endsWith('.js'));
  for (const file of files) {
    const fullPath = path.join(dir, file);
    try {
      const event = require(fullPath);
      if (!event || typeof event.name !== 'string' || typeof event.execute !== 'function') {
        log.warn('Skipping invalid event module', { file });
        continue;
      }
      const wrapped = async (...args) => {
        try {
          await event.execute(...args);
        } catch (error) {
          log.error(`Event handler failed: ${event.name}`, error);
        }
      };
      if (event.once) client.once(event.name, wrapped);
      else client.on(event.name, wrapped);
      registered.push({ name: event.name, once: Boolean(event.once), file });
    } catch (error) {
      log.error(`Failed to load event ${file}`, error);
    }
  }
  log.info(`Loaded ${registered.length} events`, { events: registered.map(e => e.name) });
  return registered;
}

module.exports = { loadEvents };
