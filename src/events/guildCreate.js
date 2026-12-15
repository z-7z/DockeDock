'use strict';

const { createLogger } = require('../utils/logger');
const { ensureGuildDockeEmoji, ensureGuildIcons } = require('../systems/branding');
const { setIcon } = require('../utils/icons');
const { refreshIdlePresence } = require('../systems/presence');

const log = createLogger('GuildCreate');

module.exports = {
  name: 'guildCreate',
  once: false,
  async execute(guild) {
    if (!guild) return;
    log.info(`Joined server ${guild.name}`, { guildId: guild.id, members: guild.memberCount });

    // Refresh the idle text so "Docke Guarding N Servers" reflects the new server count.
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

    // When application emojis are not available, add the 3D Fluency icon set
    // to the new server too (skips anything already present).
    try {
      const icons = await ensureGuildIcons(guild);
      for (const [key, emoji] of icons) {
        if (emoji?.id) setIcon(key, emoji.id, guild.id);
      }
    } catch (error) {
      log.debug('Docke 3D icons could not be added to the new server', { guildId: guild.id, error: error?.message || String(error) });
    }
  },
};
