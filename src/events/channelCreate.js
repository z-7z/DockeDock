'use strict';

const { onChannelCreate } = require('../systems/gatewayLogs');

module.exports = {
  name: 'channelCreate',
  once: false,
  async execute(channel) {
    await onChannelCreate(channel);
  },
};
