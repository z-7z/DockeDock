'use strict';

const { createLogger } = require('../utils/logger');
const { ensureGuildDockeEmoji } = require('../systems/branding');
const { restoreIdlePresence, getActiveCount } = require('../systems/presence');

const log = createLogger('GuildCreate');

module.exports = {
  name: 'guildCreate',
  once: false,
  async execute(guild) {
    if (!guild) return;
    log.info(`Joined server ${guild.name}`, { guildId: guild.id, members: guild.memberCount });

    // Keep the "Docke Run In: N" presence fresh as the server count changes
    // (unless a command is currently showing the thinking presence).
    if (getActiveCount() === 0) restoreIdlePresence();

    // Application emojis work everywhere; when unavailable, try to upload the
    // Docke emoji straight into the new server so titles keep their brand mark.
    try {
      const uploaded = await ensureGuildDockeEmoji(guild);
      if (uploaded) {
        log.info('Docke emoji added to the new server', { guildId: guild.id, emojiId: uploaded.id });
      }
    } catch (error) {
      log.debug('Docke emoji could not be added to the new server', { guildId: guild.id, error: error?.message || String(error) });
    }
  },
};
