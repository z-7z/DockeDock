'use strict';

const { onMemberUpdate } = require('../systems/gatewayLogs');

module.exports = {
  name: 'guildMemberUpdate',
  once: false,
  async execute(oldMember, newMember) {
    await onMemberUpdate(oldMember, newMember);
  },
};
