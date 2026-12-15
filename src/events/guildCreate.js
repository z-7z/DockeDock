'use strict';

const { createLogger } = require('../utils/logger');
const { ensureGuildDockeEmoji } = require('../systems/branding');
const { refreshIdlePresence } = require('../systems/presence');

const log = createLogger('GuildCreate');

module.exports = {
  name: 'guildCreate',
  once: false,
  async execute(guild) {
    if (!guild) return;
    log.info(`Joined server ${guild.name}`, { guildId: guild.id, members: guild.memberCount });

    // Refresh the idle text so "Docke Run In: N" reflects the new server count.
    refreshIdlePresence();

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
