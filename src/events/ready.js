'use strict';

const { createLogger } = require('../utils/logger');
const { setClient, restoreIdlePresence, resetIdlePhase } = require('../systems/presence');
const { refreshDockeEmojiAvailability, refreshDockeIcons } = require('../systems/branding');
const { startSweeper } = require('../systems/cleanup');
const { startSweeper: startRoleManagerSweeper } = require('../systems/rolemgr');
const { startRaidExpiryWatcher } = require('../systems/antiraid');
const { startTempBanWatcher } = require('../systems/traps');
const { startGiveawayWatcher } = require('../systems/giveaway');
const { startReminderWatcher } = require('../systems/reminders');
const { startWatcher: startTicketWatcher } = require('../systems/tickets');
const config = require('../config');

const log = createLogger('Ready');

module.exports = {
  name: 'clientReady',
  once: true,
  async execute(client) {
    setClient(client);
    // Every (re)connect starts the idle rotation on "Docke On Duty • Keeping Your Server Safe".
    resetIdlePhase();
    restoreIdlePresence();

    log.info(`Logged in as ${client.user.tag}`, {
      userId: client.user.id,
      guilds: client.guilds.cache.size,
      node: process.version,
      env: config.nodeEnv,
    });

    // Image moderation status summary (never log credentials).
    if (config.sightengineUser && config.sightengineSecret) {
      log.info('Sightengine credentials detected; image moderation can be enabled per server', {
        model: config.sightengineModel,
      });
    } else if (config.sightengineUser || config.sightengineSecret) {
      log.warn('Only one Sightengine credential is set; both SIGHTENGINE_API_USER and SIGHTENGINE_API_SECRET are required. Image moderation is disabled');
    } else {
      log.warn('Sightengine credentials are not set; image moderation is disabled (no images will be deleted)');
    }

    try {
      await refreshDockeEmojiAvailability(client);
    } catch (error) {
      log.debug('Docke emoji availability check failed', error);
    }

    // v1.4: upload/reuse the small 3D Fluency icon set (shield, deny, trash,
    // stats, safe) so trap cards can use them. Best-effort only.
    try {
      await refreshDockeIcons(client);
    } catch (error) {
      log.debug('Docke 3D Fluency icon setup failed', error);
    }

    // Idempotent: each call replaces the previous interval and binds it to the
    // current client (important after a watchdog reconnect creates a new client).
    startSweeper();
    startRoleManagerSweeper(client);
    startRaidExpiryWatcher(client);
    startTempBanWatcher(client);
    startGiveawayWatcher(client);
    startReminderWatcher(client);

    log.info('DockeDock is ready. Prefix commands are active.');
  },
};
