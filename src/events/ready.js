'use strict';

const { createLogger } = require('../utils/logger');
const { setClient, restoreIdlePresence } = require('../systems/presence');
const { refreshDockeEmojiAvailability } = require('../systems/branding');
const { startSweeper } = require('../systems/cleanup');
const { startSweeper: startRoleManagerSweeper } = require('../systems/rolemgr');
const { startRaidExpiryWatcher } = require('../systems/antiraid');
const config = require('../config');

const log = createLogger('Ready');

let sweeperStarted = false;

module.exports = {
  name: 'clientReady',
  once: true,
  async execute(client) {
    setClient(client);
    restoreIdlePresence();

    log.info(`Logged in as ${client.user.tag}`, {
      userId: client.user.id,
      guilds: client.guilds.cache.size,
      node: process.version,
      env: config.nodeEnv,
    });

    // Image moderation status summary (never log the key itself).
    if (config.nsfwApiKey) {
      log.info('Image moderation API key detected; image moderation can be enabled per server');
    } else {
      log.warn('NSFW_API_KEY is not set; image moderation is disabled (no images will be deleted)');
    }

    try {
      await refreshDockeEmojiAvailability(client);
    } catch (error) {
      log.debug('Docke emoji availability check failed', error);
    }

    if (!sweeperStarted) {
      sweeperStarted = true;
      startSweeper();
      startRoleManagerSweeper(client);
      startRaidExpiryWatcher(client);
    }

    log.info('DockeDock is ready. Prefix commands are active.');
  },
};
