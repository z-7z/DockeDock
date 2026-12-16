'use strict';

/**
 * Official DockeDock links.
 *
 * `dsc.gg/dockedock` is the OFFICIAL DockeDock server link.
 * v1.6 rule: the link is NOT repeated everywhere. It only appears in two
 * places: the bot status rotation and `.botinfo`. `.say` messages, cards and
 * `.help` intentionally do not include it.
 *
 * v2.0: the project is open source on GitHub and that repository link is what
 * partnership messages point to (the owner's Discord server is not public).
 */

const OFFICIAL_INVITE_URL = 'https://dsc.gg/dockedock';
const OFFICIAL_INVITE_LABEL = 'dsc.gg/dockedock';
const REPO_URL = 'https://github.com/z-7z/DockeDock';
const REPO_LABEL = 'github.com/z-7z/DockeDock';

module.exports = {
  OFFICIAL_INVITE_URL,
  OFFICIAL_INVITE_LABEL,
  REPO_URL,
  REPO_LABEL,
};
