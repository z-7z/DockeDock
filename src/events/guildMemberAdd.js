'use strict';

const { handleMemberAdd } = require('../systems/antiraid');
const { isTempBanned } = require('../systems/traps');
const { sendWelcomeMessage } = require('../systems/welcome');
const { applyAutoRoles } = require('../systems/autorole');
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
    // v1.9: welcome message for human members (best effort, never throws).
    if (member?.guild && member.user && !member.user.bot) {
      try {
        await sendWelcomeMessage(member);
      } catch (error) {
        log.debug('Welcome message failed', error);
      }
      try {
        await applyAutoRoles(member);
      } catch (error) {
        log.debug('Autorole assignment failed', error);
      }
    }
    await handleMemberAdd(member);
  },
};
