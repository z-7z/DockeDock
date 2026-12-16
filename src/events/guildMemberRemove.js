'use strict';

const { onMemberRemove } = require('../systems/gatewayLogs');
const { sendLeaveMessage } = require('../systems/welcome');
const { createLogger } = require('../utils/logger');

const log = createLogger('GuildMemberRemove');

module.exports = {
  name: 'guildMemberRemove',
  once: false,
  async execute(member) {
    // v2.0: leave message for human members (best effort, never throws).
    try {
      if (member?.guild && member.user && !member.user.bot) {
        await sendLeaveMessage(member);
      }
    } catch (error) {
      log.debug('Leave message failed', error);
    }
    await onMemberRemove(member);
  },
};
