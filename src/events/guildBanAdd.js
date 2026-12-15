'use strict';

const { onBanAdd } = require('../systems/gatewayLogs');

module.exports = {
  name: 'guildBanAdd',
  once: false,
  async execute(ban) {
    await onBanAdd(ban);
  },
};
