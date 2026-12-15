'use strict';

const { onMemberRemove } = require('../systems/gatewayLogs');

module.exports = {
  name: 'guildMemberRemove',
  once: false,
  async execute(member) {
    await onMemberRemove(member);
  },
};
