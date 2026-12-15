'use strict';

const { handleMemberAdd } = require('../systems/antiraid');
const { isTempBanned } = require('../systems/traps');
const { createLogger } = require('../utils/logger');

const log = createLogger('GuildMemberAdd');

module.exports = {
  name: 'guildMemberAdd',
  once: false,
  async execute(member) {
    // A member with an active temporary ban (hackers trap) must not slip back
    // in while the ban is still running: re-apply the ban immediately.
    try {
      if (member?.guild && member.user && !member.user.bot) {
        const record = isTempBanned(member.guild.id, member.id);
        if (record) {
          try {
            await member.guild.members.ban(member.id, { reason: 'DockeDock hackers trap: temporary ban still active' });
            return;
          } catch (error) {
            log.debug('Could not re-apply the temporary ban on rejoin', error);
          }
        }
      }
    } catch (error) {
      log.debug('Temporary ban rejoin check failed', error);
    }
    await handleMemberAdd(member);
  },
};
