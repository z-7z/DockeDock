'use strict';

/**
 * Branding helpers: detect whether the custom Docke emoji is available so the
 * title can omit it (without substituting anything) when it is not.
 */

const { DOCKE_EMOJI_ID, setDockeEmojiAvailable, resetDockeEmojiAvailability } = require('../utils/ui');
const { createLogger } = require('../utils/logger');

const log = createLogger('Branding');

async function refreshDockeEmojiAvailability(client) {
  if (!client) return true;

  // Guild emojis (any guild the bot is in).
  if (client.emojis?.cache?.has(DOCKE_EMOJI_ID)) {
    setDockeEmojiAvailable(true);
    return true;
  }

  // Application emojis owned by the bot itself.
  try {
    if (client.application && client.application.emojis) {
      const emojis = await client.application.emojis.fetch();
      if (emojis && emojis.has(DOCKE_EMOJI_ID)) {
        setDockeEmojiAvailable(true);
        return true;
      }
    }
  } catch (error) {
    // If the lookup fails we cannot know; keep the current state.
    log.debug('Could not fetch application emojis', error);
    return true;
  }

  // The emoji was positively not found in any accessible source.
  resetDockeEmojiAvailability();
  setDockeEmojiAvailable(false);
  log.warn('Docke emoji is not available in any accessible guild or application emoji list; titles will omit it');
  return false;
}

module.exports = { refreshDockeEmojiAvailability };
